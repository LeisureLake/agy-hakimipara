import { parseHistoryKey, storedMessageSender } from './v5/legacy-storage.js';
import { documentStats, tokenizeDetailed, field, computeEvidenceSaturation, textOf, passesMemoryQueryGate, } from './v5/memory-tokens.js';
import { truncateText } from './md-to-plain.js';
export { tokenizeDetailed, tokenizeMultilingual, passesMemoryQueryGate, computeEvidenceSaturation, } from './v5/memory-tokens.js';
export { isShortTermStateFact, computeMemoryDecayFactor, computeFirstEraProtectionRate, evaluateFirstEraProtection, computeMemoryClarity, extractMemoryLookupHint, formatFactByClarity, computeJaccardSimilarity, fuseRrfAndMmr, } from './v5/memory-clarity.js';
function bm25Document(text, key) {
    const cacheable = key && typeof key === 'object' && typeof text === 'string' && text.length <= 2048;
    if (cacheable) {
        const hit = documentStats.get(key);
        if (hit && hit.text === text)
            return hit;
    }
    else if (key && typeof key === 'object') {
        documentStats.delete(key);
    }
    const { tokens, wordTokens } = tokenizeDetailed(text);
    const tf = new Map();
    for (const tok of tokens)
        tf.set(tok, (tf.get(tok) || 0) + 1);
    const stats = { length: tokens.length, wordTokens, tf };
    if (cacheable)
        documentStats.set(key, { ...stats, text });
    return stats;
}
/**
 * 对候选文档列表按 Okapi BM25 计算与 queryText 的相关性得分，并附带稀有度证据饱和度 evidenceC
 */
export function rankByBm25(items, queryText, opts = {}) {
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0)
        return [];
    const getText = typeof opts.getText === 'function'
        ? opts.getText
        : (x) => String(field(x, 'content') ?? field(x, 'text') ?? x ?? '');
    const k1 = Number.isFinite(Number(opts.k1)) ? Number(opts.k1) : 1.5;
    const b = Number.isFinite(Number(opts.b)) ? Number(opts.b) : 0.75;
    const minScore = Number.isFinite(Number(opts.minScore)) ? Number(opts.minScore) : 0.05;
    const minEvidenceC = Number.isFinite(Number(opts.minEvidenceC))
        ? Math.max(0, Number(opts.minEvidenceC))
        : 0;
    const evidenceK = Number.isFinite(Number(opts.evidenceK)) ? Math.max(0.1, Number(opts.evidenceK)) : 1.15;
    const qDetail = tokenizeDetailed(queryText);
    if (qDetail.tokens.length === 0)
        return [];
    const uniqueQ = [...new Set(qDetail.tokens)].slice(0, 64);
    const nDocs = list.length;
    // 虚拟语料平滑底数：防止小记忆池（如刚开始只有 1~3 条记忆）把唯一命中的专有名词压成低 IDF
    const effectiveEvidenceN = Math.max(nDocs, 6);
    const docDetails = new Array(nDocs);
    const getDocumentKey = typeof opts.getDocumentKey === 'function' ? opts.getDocumentKey : null;
    let totalDl = 0;
    const df = new Map();
    for (const t of uniqueQ)
        df.set(t, 0);
    for (let i = 0; i < nDocs; i += 1) {
        const dd = bm25Document(getText(list[i]), getDocumentKey?.(list[i]));
        docDetails[i] = dd;
        totalDl += dd.length;
        const tfMap = dd.tf;
        for (const qt of uniqueQ) {
            if (tfMap.has(qt))
                df.set(qt, (df.get(qt) || 0) + 1);
        }
    }
    const avgDl = Math.max(1, totalDl / nDocs);
    const idf = new Map();
    const evidenceIdf = new Map();
    for (const qt of uniqueQ) {
        const docFreq = df.get(qt) || 0;
        if (docFreq <= 0)
            continue;
        idf.set(qt, Math.log(1 + (nDocs - docFreq + 0.5) / (docFreq + 0.5)));
        evidenceIdf.set(qt, Math.log(1 + (effectiveEvidenceN - docFreq + 0.5) / (docFreq + 0.5)));
    }
    const norm = Math.max(1, Math.sqrt(uniqueQ.length));
    const scored = [];
    for (let i = 0; i < nDocs; i += 1) {
        const dd = docDetails[i];
        const tfMap = dd.tf;
        const dl = Math.max(1, dd.length);
        let rawScore = 0;
        let evidenceRaw = 0;
        const matchedTerms = [];
        for (const [qt, termIdf] of idf.entries()) {
            const tf = tfMap.get(qt) || 0;
            if (tf <= 0)
                continue;
            const denom = tf + k1 * (1 - b + b * (dl / avgDl));
            rawScore += termIdf * ((tf * (k1 + 1)) / denom);
            matchedTerms.push(qt);
            // 证据饱和度仅累计真实词级匹配权重（不被长句 query 长度稀释，单字词降权防泛动词误碰）
            const evIdf = evidenceIdf.get(qt) || termIdf;
            let granularityWeight = 0.75;
            if (qDetail.wordTokens.has(qt) || dd.wordTokens.has(qt)) {
                granularityWeight = 1.0;
            }
            else if ([...qt].length <= 1) {
                granularityWeight = 0.22;
            }
            evidenceRaw += evIdf * granularityWeight;
        }
        const score = Math.round((rawScore / norm) * 10000) / 10000;
        const evidenceC = computeEvidenceSaturation(evidenceRaw, evidenceK);
        if (score >= minScore && evidenceC >= minEvidenceC) {
            scored.push({
                item: list[i],
                score,
                index: i,
                evidenceRaw: Math.round(evidenceRaw * 10000) / 10000,
                evidenceC,
                matchedTerms,
            });
        }
    }
    scored.sort((a, b2) => b2.score - a.score || b2.evidenceC - a.evidenceC || a.index - b2.index);
    return scored;
}
/**
 * 混合三路召回：置顶常驻 + BM25 当前话题高相关老记忆 + 最新近期记忆
 * 支持可选闲聊门控（chitchatGate）、证据门槛（minEvidenceC）与无证据禁凑数（skipRecencyFillOnNonEmptyQuery）。
 *
 */
export function selectHybridMemories(allItems, opts = {}) {
    const list = Array.isArray(allItems) ? allItems : [];
    const limit = Math.max(0, Number(opts.limit) || 12);
    if (limit <= 0 || list.length === 0)
        return [];
    const isPinned = typeof opts.isPinned === 'function' ? opts.isPinned : (x) => Boolean(field(x, 'pinned'));
    const getTime = typeof opts.getTime === 'function'
        ? opts.getTime
        : (x) => Number(field(x, 'updatedAt') ?? field(x, 'createdAt') ?? 0) || 0;
    const getText = typeof opts.getText === 'function' ? opts.getText : textOf;
    const queryText = String(opts.queryText || '').trim();
    const chitchatGate = opts.chitchatGate === true;
    const minEvidenceC = Number.isFinite(Number(opts.minEvidenceC))
        ? Math.max(0, Number(opts.minEvidenceC))
        : 0;
    const skipRecencyFill = opts.skipRecencyFillOnNonEmptyQuery === true;
    const strictEvidenceMode = chitchatGate || minEvidenceC > 0 || skipRecencyFill;
    if (!queryText && list.length <= limit) {
        return [...list].sort((a, b) => Number(isPinned(b)) - Number(isPinned(a)) || getTime(b) - getTime(a));
    }
    if (queryText && !strictEvidenceMode && list.length <= limit) {
        const ranked = rankByBm25(list, queryText, {
            getText,
            getDocumentKey: opts.getDocumentKey,
            minScore: 0.05,
        });
        const scoreMap = new Map(ranked.map((r) => [r.item, r.score]));
        return [...list].sort((a, b) => {
            const sa = scoreMap.get(a) || 0;
            const sb = scoreMap.get(b) || 0;
            if (sa !== sb)
                return sb - sa;
            return Number(isPinned(b)) - Number(isPinned(a)) || getTime(b) - getTime(a);
        });
    }
    const chosen = [];
    const chosenSet = new Set();
    const pushUnique = (item) => {
        if (!item || chosenSet.has(item) || chosen.length >= limit)
            return false;
        chosenSet.add(item);
        chosen.push(item);
        return true;
    };
    // 1. 置顶条目优先常驻
    const pinned = list.filter((x) => isPinned(x)).sort((a, b) => getTime(b) - getTime(a));
    for (const p of pinned) {
        if (chosen.length >= limit)
            break;
        pushUnique(p);
    }
    if (chosen.length >= limit)
        return chosen;
    // 若启用了闲聊门控且当前 query 属于低信息量闲聊，仅返回置顶常驻条目，0 噪音跳过检索与近期凑数
    if (queryText && chitchatGate && !passesMemoryQueryGate(queryText)) {
        return chosen;
    }
    const restPool = list.filter((x) => !chosenSet.has(x));
    const remainingSlots = limit - chosen.length;
    // 2. BM25 话题高相关召回
    if (queryText) {
        const bm25Quota = skipRecencyFill ? remainingSlots : Math.max(1, Math.ceil(remainingSlots * 0.65));
        const ranked = rankByBm25(restPool, queryText, {
            getText,
            getDocumentKey: opts.getDocumentKey,
            minScore: 0.08,
            minEvidenceC,
        });
        let pickedBm25 = 0;
        for (const r of ranked) {
            if (pickedBm25 >= bm25Quota || chosen.length >= limit)
                break;
            if (pushUnique(r.item))
                pickedBm25 += 1;
        }
    }
    // 3. 其余槽位按时间倒序补充最新近期记忆（开启 skipRecencyFill 且有具体 query 时不硬凑无关旧账）
    if (chosen.length < limit && !(queryText && skipRecencyFill)) {
        const byRecent = restPool.filter((x) => !chosenSet.has(x)).sort((a, b) => getTime(b) - getTime(a));
        for (const rec of byRecent) {
            if (chosen.length >= limit)
                break;
            pushUnique(rec);
        }
    }
    return chosen;
}
export function compactOneLine(text, maxLen = 64) {
    const s = String(text ?? '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!s)
        return '';
    return s.length > maxLen ? `${truncateText(s, maxLen)}…` : s;
}
function formatAgeBrief(ts, nowMs) {
    const n = Number(ts) || 0;
    if (!n || n <= 0)
        return '';
    const diffMin = Math.max(0, Math.round((nowMs - n) / 60000));
    if (diffMin < 1)
        return '刚刚';
    if (diffMin < 60)
        return `${diffMin}分钟前`;
    const diffHr = Math.round(diffMin / 60);
    if (diffHr < 48)
        return `${diffHr}小时前`;
    return `${Math.round(diffHr / 24)}天前`;
}
// 主人视角的排序和展示最多都用到最后 8 条有效消息。普通群友仍需完整历史判断参与关系。
function recentForSummary(messages, owner) {
    if (!Array.isArray(messages))
        return [];
    if (!owner)
        return messages.filter((x) => x && (x.plain || x.text));
    const tail = [];
    for (let i = messages.length - 1; i >= 0 && tail.length < 8; i--) {
        const msg = messages[i];
        if (msg && (msg.plain || msg.text))
            tail.push(msg);
    }
    return tail.reverse();
}
/**
 * 为二代私聊构建「跨群近期记忆摘要」，解决私聊与群聊“两个脑子不互通”的问题，
 * 同时按身份严格分级防跨群泄密：
 * - 主人私聊（isOwner=true）：可跨读所有白名单活跃群的近期对话与进行中话题；
 * - 普通好友私聊（isOwner=false）：仅允许读取该用户本人实际发过言的共同群中，
 *   猫猫对他的群内印象、他本人与猫猫的近期互动、以及相关话题，绝不泄露其他群的内容。
 */
function createMemoryQuery({ privateKey = '', isOwner = false, ownerQQ = '', ownerWechatId = '', groupEntries = [], privateEntries = [], allowCrossPlatformForOwner = true, contextQuery = '', sanitize = (s) => String(s ?? ''), firstBlockOnly = false, maxGroups = 3, maxMessages = 4, maxChars = 900, nowMs = Date.now(), } = {}) {
    const rawPrivKey = String(privateKey ?? '').trim();
    const isDesktopPetKey = /^desktop:pet$/i.test(rawPrivKey);
    let targetPlat = 'qq';
    let targetUid = '';
    if (isDesktopPetKey) {
        if (!isOwner)
            return null;
        targetPlat = 'desktop';
        targetUid = String(ownerQQ ?? '').trim() || 'desktop_owner';
    }
    else {
        const m = parseHistoryKey(rawPrivKey, 'private');
        if (!m)
            return null;
        targetPlat = m.platform;
        targetUid = m.id;
    }
    const cleanOwnerQq = String(ownerQQ ?? '').trim();
    const cleanOwnerWx = String(ownerWechatId ?? '')
        .trim()
        .replace(/^wechat:private:/i, '');
    const ownerUidSet = new Set([
        cleanOwnerQq,
        cleanOwnerWx,
        ...(isOwner && targetUid && targetPlat !== 'desktop' ? [targetUid] : []),
    ].filter(Boolean));
    const resolvedOwnerUid = targetPlat === 'qq'
        ? cleanOwnerQq || (isOwner ? targetUid : '')
        : targetPlat === 'wechat'
            ? cleanOwnerWx || (isOwner ? targetUid : '')
            : cleanOwnerQq;
    const crossPlatformOwner = Boolean(isOwner && allowCrossPlatformForOwner !== false);
    const groupLimit = Math.max(1, Math.min(8, Number(maxGroups) || 3));
    const msgLimit = Math.max(1, Math.min(8, Number(maxMessages) || 4));
    const charBudget = Math.max(200, Math.min(2500, Number(maxChars) || 900));
    const candidates = [];
    return {
        isDesktopPetKey,
        rawPrivKey,
        targetPlat,
        targetUid,
        cleanOwnerQq,
        cleanOwnerWx,
        ownerUidSet,
        resolvedOwnerUid,
        crossPlatformOwner,
        groupLimit,
        msgLimit,
        charBudget,
        candidates,
        groupEntries,
        privateEntries,
        contextQuery,
        sanitize,
        firstBlockOnly,
        nowMs,
        isOwner,
    };
}
function collectGroupCandidates({ targetPlat, targetUid, crossPlatformOwner, candidates, groupEntries, isOwner, }) {
    for (const entry of Array.isArray(groupEntries) ? groupEntries : []) {
        const key = String(entry?.key ?? '');
        const gm = parseHistoryKey(key, 'group');
        const st = entry?.state;
        if (!gm || !st || typeof st !== 'object')
            continue;
        const groupPlat = gm.platform;
        if (!crossPlatformOwner && groupPlat !== targetPlat)
            continue;
        const groupId = gm.id;
        const recent = recentForSummary(st.recentMessages, isOwner);
        const topics = Array.isArray(st.activeTopics) ? st.activeTopics.filter((t) => t && t.text) : [];
        const impressions = st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {};
        let userMessages = [];
        let userNames = new Set();
        if (!isOwner) {
            userMessages = recent.filter((x) => !x.isSelf && storedMessageSender(x) === targetUid);
            if (userMessages.length === 0)
                continue; // 强隔离：非主人只能看自己发过言的共同群
            for (const um of userMessages) {
                const nm = String(um.sender ?? '').trim();
                if (nm)
                    userNames.add(nm);
            }
        }
        else if (recent.length === 0 && topics.length === 0) {
            continue;
        }
        const lastMsgTs = recent.length ? Number(recent[recent.length - 1]?.time) || 0 : 0;
        const lastTopicTs = topics.reduce((mx, t) => Math.max(mx, Number(t.lastMentionAt) || 0), 0);
        const lastActiveAt = Math.max(lastMsgTs, lastTopicTs, Number(st.lastAiReplyAt) || 0, Number(st.lastIncomingAt) || 0);
        const searchCorpus = [
            `${groupPlat === 'wechat' ? '微信群' : '群'}${groupId}`,
            ...topics.map((t) => t.text),
            ...recent.slice(-8).map((x) => String(x.plain || x.text || '')),
        ].join(' ');
        candidates.push({
            kind: 'group',
            groupPlat,
            groupId,
            st,
            recent,
            topics,
            impressions,
            userNames,
            lastActiveAt,
            searchCorpus,
        });
    }
}
function collectOwnerCandidates({ isDesktopPetKey, rawPrivKey, targetPlat, targetUid, cleanOwnerQq, cleanOwnerWx, crossPlatformOwner, candidates, privateEntries, isOwner, }) {
    // 主人跨端私聊记忆互通（QQ私聊 ↔ 微信私聊 ↔ 桌面萌宠）
    if (crossPlatformOwner && Array.isArray(privateEntries)) {
        for (const pEntry of privateEntries) {
            const pKey = String(pEntry?.key ?? '').trim();
            const st = pEntry?.state;
            if (!pKey || !st || typeof st !== 'object')
                continue;
            if (pKey.toLowerCase() === rawPrivKey.toLowerCase())
                continue;
            let pPlat = '';
            let pUid = '';
            let channelLabel = '';
            let selfWho = '你';
            let peerFallback = '主人';
            if (/^desktop:pet$/i.test(pKey)) {
                if (isDesktopPetKey)
                    continue;
                pPlat = 'desktop';
                pUid = cleanOwnerQq || 'desktop_owner';
                channelLabel = '桌面萌宠';
                selfWho = '你(桌宠)';
                peerFallback = '主人(桌宠)';
            }
            else {
                const pm = parseHistoryKey(pKey, 'private');
                if (!pm)
                    continue;
                pPlat = pm.platform;
                pUid = pm.id;
                if (pPlat === targetPlat && pUid === targetUid)
                    continue;
                const verifiedOwner = pEntry.isOwner === true ||
                    (pPlat === 'qq' && cleanOwnerQq && pUid === cleanOwnerQq) ||
                    (pPlat === 'wechat' && cleanOwnerWx && pUid === cleanOwnerWx);
                if (!verifiedOwner)
                    continue;
                channelLabel = pPlat === 'wechat' ? `微信私聊 ${pUid}` : `QQ私聊 ${pUid}`;
                selfWho = pPlat === 'wechat' ? '你(微信)' : '你(QQ)';
                peerFallback = pPlat === 'wechat' ? '主人(微信)' : '主人(QQ)';
            }
            const recent = recentForSummary(st.recentMessages, isOwner);
            const topics = Array.isArray(st.activeTopics) ? st.activeTopics.filter((t) => t && t.text) : [];
            if (recent.length === 0 && topics.length === 0)
                continue;
            const lastMsgTs = recent.length ? Number(recent[recent.length - 1]?.time) || 0 : 0;
            const lastTopicTs = topics.reduce((mx, t) => Math.max(mx, Number(t.lastMentionAt) || 0), 0);
            const lastActiveAt = Math.max(lastMsgTs, lastTopicTs, Number(st.lastAiReplyAt) || 0, Number(st.lastIncomingAt) || 0);
            const searchCorpus = [
                channelLabel,
                ...topics.map((t) => t.text),
                ...recent.slice(-8).map((x) => String(x.plain || x.text || '')),
            ].join(' ');
            candidates.push({
                kind: 'owner_dm',
                groupPlat: pPlat,
                groupId: pUid,
                channelLabel,
                selfWho,
                peerFallback,
                st,
                recent,
                topics,
                impressions: {},
                userNames: new Set(),
                lastActiveAt,
                searchCorpus,
            });
        }
    }
}
function renderCrossGroupMemory({ targetUid, ownerUidSet, resolvedOwnerUid, groupLimit, msgLimit, charBudget, candidates, contextQuery, sanitize, firstBlockOnly, nowMs, isOwner, }, neutralHeading = false, identity) {
    if (candidates.length === 0)
        return '';
    // 结合 BM25 话题相关度与最近活跃时间筛选出最相关的前 N 个跨端会话/群聊
    const pickedGroups = selectHybridMemories(candidates, {
        queryText: String(contextQuery || '').trim(),
        limit: groupLimit,
        getText: (g) => g.searchCorpus,
        getDocumentKey: (g) => g.st,
        isPinned: () => false,
        getTime: (g) => g.lastActiveAt,
    });
    const blocks = [];
    for (const g of pickedGroups) {
        if (firstBlockOnly && blocks.length)
            break;
        const age = formatAgeBrief(g.lastActiveAt, nowMs);
        const titlePrefix = g.kind === 'owner_dm' ? g.channelLabel : `${g.groupPlat === 'wechat' ? '微信群' : '群'} ${g.groupId}`;
        const sourceTimes = [];
        const subLines = [`[${titlePrefix}${age ? ` · 最近活跃 ${age}` : ''}]`];
        // 1. 话题摘要（最多 2 条）
        if (g.topics.length > 0) {
            const topTopics = selectHybridMemories(g.topics, {
                queryText: String(contextQuery || '').trim(),
                limit: 2,
                getText: (t) => `${t.text} ${t.pendingQuestion || ''}`,
                isPinned: () => false,
                getTime: (t) => Number(t.lastMentionAt) || 0,
            });
            for (const topic of topTopics)
                sourceTimes.push(Number(topic.lastMentionAt));
            const topicStr = topTopics
                .map((t) => compactOneLine(sanitize(t.text), 48))
                .filter(Boolean)
                .join('；');
            if (topicStr)
                subLines.push(`  话题：${topicStr}`);
        }
        // 2. 非主人时附加猫猫对该用户本人在该群的印象
        if (!isOwner && g.kind !== 'owner_dm') {
            const impHits = [];
            for (const [name, rec] of Object.entries(g.impressions)) {
                if (name === targetUid || g.userNames.has(name)) {
                    const note = compactOneLine(sanitize(typeof rec === 'string' ? rec : rec?.note || ''), 60);
                    if (note)
                        impHits.push(`${sanitize(name)}(${note})`);
                }
            }
            if (impHits.length > 0) {
                subLines.push(`  群内印象：${impHits.slice(0, 2).join('；')}`);
            }
        }
        // 3. 近期消息精简摘录
        let pickedMsgs = [];
        if (isOwner) {
            pickedMsgs = g.recent.slice(-msgLimit);
        }
        else {
            // 普通群友：只取他自己说的话，以及紧接在他之后的猫猫回复（防泄露群内其他路人对话）
            const rel = [];
            for (let i = 0; i < g.recent.length; i += 1) {
                const cur = g.recent[i];
                const isTargetUser = !cur.isSelf && storedMessageSender(cur) === targetUid;
                if (isTargetUser) {
                    rel.push(cur);
                    const next = g.recent[i + 1];
                    if (next && next.isSelf) {
                        rel.push(next);
                        i += 1;
                    }
                }
            }
            pickedMsgs = rel.slice(-msgLimit);
        }
        const appendSelectedMessages = () => {
            for (const msg of pickedMsgs) {
                let who = g.kind === 'owner_dm' ? g.selfWho : '你(群里)';
                if (!msg.isSelf) {
                    if (g.kind === 'owner_dm') {
                        const baseName = compactOneLine(sanitize(msg.sender || g.peerFallback), 18) || g.peerFallback;
                        who = `${baseName}[主人]`;
                    }
                    else {
                        const baseName = compactOneLine(sanitize(msg.sender || '群友'), 18) || '群友';
                        const uid = storedMessageSender(msg).trim();
                        const isMsgOwner = Boolean(msg.isOwner || (uid && (uid === resolvedOwnerUid || ownerUidSet.has(uid))));
                        const isTargetSelf = Boolean(uid && uid === targetUid);
                        let roleTag = '';
                        if (isTargetSelf && isMsgOwner)
                            roleTag = '[主人/当前私聊对象]';
                        else if (isTargetSelf)
                            roleTag = '[当前私聊对象]';
                        else if (isMsgOwner)
                            roleTag = '[主人]';
                        who = uid ? `${baseName}(${uid})${roleTag}` : `${baseName}${roleTag}`;
                    }
                }
                const body = compactOneLine(sanitize(msg.plain || msg.text || ''), 64);
                if (body)
                    subLines.push(`  - ${who}：${body}`);
            }
        };
        appendSelectedMessages();
        if (subLines.length > 1) {
            identity?.push(JSON.stringify([g.kind, g.groupPlat, g.groupId, titlePrefix, g.lastActiveAt, sourceTimes,
                pickedMsgs.map(m => m.time), subLines.slice(1)]));
            blocks.push(subLines.join('\n'));
        }
    }
    if (blocks.length === 0)
        return '';
    const header = isOwner
        ? (neutralHeading ? '【跨端近期记忆（主人视野）】' : '【跨端与跨群近期记忆（主人视野 · 以下是你在QQ/微信/桌宠与各群刚聊过的内容，共用同一颗猫猫脑子）】')
        : '【共同群聊记忆（你与对方在共同群里的近期互动与印象；绝不提及对方不在的其他群）】';
    const joined = `${header}\n${blocks.join('\n')}`;
    if (joined.length <= charBudget)
        return joined;
    return `${joined.slice(0, charBudget - 1)}…`;
}
export function buildPrivateCrossGroupMemory(options = {}) {
    const query = createMemoryQuery(options);
    if (!query)
        return '';
    collectGroupCandidates(query);
    collectOwnerCandidates(query);
    return renderCrossGroupMemory(query, options.neutralHeading, options.identity);
}
