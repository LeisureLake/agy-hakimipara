import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordOperationFailure } from '../runtime-error-telemetry.js';
import { BiliAuthError, isTimeInWindow, normalizeBiliConfig, signWbi, API_ORIGIN, SAFE_MID_RE, atomicWriteSecretJson, readJsonSafe, readResponseExactJson, } from '../bili/helpers-and-wbi.js';
import { discardResponse } from './bili-media.js';
export function createCommentQuota(now, quotaFile, roamFile) {
    function getTodayQuota(dailyLimit = 10) {
        const today = new Date(now()).toLocaleDateString('sv-SE');
        const q = readJsonSafe(quotaFile(), { date: today, comments: 0 });
        const used = q?.date === today ? Number(q.comments) || 0 : 0;
        return {
            date: today,
            commentsUsed: used,
            commentsLimit: dailyLimit,
        };
    }
    function incrementCommentQuota() {
        const today = new Date(now()).toLocaleDateString('sv-SE');
        const q = readJsonSafe(quotaFile(), { date: today, comments: 0 });
        const used = q?.date === today ? Number(q.comments) || 0 : 0;
        atomicWriteSecretJson(quotaFile(), {
            date: today,
            comments: used + 1,
            updatedAt: new Date(now()).toISOString(),
        });
    }
    function getCommentQuotaStatus(dailyLimit = 10) {
        const quota = getTodayQuota(dailyLimit);
        const limit = Math.max(0, Number(quota.commentsLimit) || 0);
        const used = Math.max(0, Number(quota.commentsUsed) || 0);
        return {
            date: quota.date,
            used,
            limit,
            remaining: Math.max(0, limit - used),
        };
    }
    function hasCommentedVideo(bvid) {
        const clean = String(bvid || '').trim();
        if (!clean)
            return false;
        const store = readJsonSafe(roamFile(), { commentedBvids: [] });
        return Array.isArray(store?.commentedBvids) && store.commentedBvids.includes(clean);
    }
    function markCommentedVideo(bvid) {
        const clean = String(bvid || '').trim();
        if (!clean)
            return;
        const todayStr = new Date(now()).toLocaleDateString('sv-SE');
        const store = readJsonSafe(roamFile(), { date: todayStr, count: 0, seenBvids: [], commentedBvids: [] }) || {};
        const prevList = Array.isArray(store.commentedBvids) ? store.commentedBvids : [];
        const nextCommented = prevList.filter((id) => id && id !== clean).slice(-499);
        nextCommented.push(clean);
        atomicWriteSecretJson(roamFile(), {
            date: store.date || todayStr,
            count: Number(store.count) || 0,
            ...(store.lastRoamAt ? { lastRoamAt: store.lastRoamAt } : {}),
            ...(store.lastBvid ? { lastBvid: store.lastBvid } : {}),
            seenBvids: Array.isArray(store.seenBvids) ? store.seenBvids : [],
            commentedBvids: nextCommented,
        });
    }
    return {
        getTodayQuota,
        hasCommentedVideo,
        incrementCommentQuota,
        markCommentedVideo,
        getCommentQuotaStatus,
    };
}
function createCommentSender(services, readVideo) {
    const { getTodayQuota, loadStoredCred, getNav, hasCommentedVideo, uploadImage, now, buildHeaders, assertNotBanned, throttle, fetchImpl, handleBiliWriteOrPollFailure, banState, incrementCommentQuota, markCommentedVideo, } = services;
    async function sendComment({ bvid = '', oid = '', type = 1, root = '', parent = '', message = '', imagePath = '', dailyLimit = 10, } = {}) {
        const msg = String(message || '').trim();
        if (!msg)
            throw new Error('评论内容不能为空');
        if (msg.length > 1000)
            throw new Error(`评论长度不能超过 1000 字（当前 ${msg.length} 字）`);
        const quota = getTodayQuota(dailyLimit);
        if (dailyLimit <= 0 || quota.commentsUsed >= dailyLimit) {
            throw new Error(`已达今日 B 站评论发送上限（${quota.commentsUsed}/${dailyLimit}），已拦截发送`);
        }
        const cred = loadStoredCred();
        if (!cred)
            throw new BiliAuthError('尚未连接 B 站账号，请先扫码登录');
        const nav = await getNav({ cred });
        if (!nav?.data?.isLogin || !nav?.data?.wbi_img) {
            throw new BiliAuthError('B站登录态已失效，请重新扫码登录');
        }
        let resolvedOid = String(oid || '').trim();
        let resolvedBvid = String(bvid || '').trim();
        if (!resolvedOid && resolvedBvid) {
            const v = await readVideo(resolvedBvid, { includeSubtitles: false, includeComments: false });
            resolvedOid = v.aid;
            resolvedBvid = v.bvid;
        }
        if (!resolvedOid) {
            throw new Error('缺少目标视频 BV 号或评论区 oid');
        }
        let resolvedRoot = String(root || '').trim();
        const resolvedParent = String(parent || '').trim();
        if (resolvedParent && (!resolvedRoot || resolvedRoot === '0')) {
            resolvedRoot = resolvedParent;
        }
        const isTopLevelVideoComment = !resolvedRoot && !resolvedParent && Boolean(resolvedBvid);
        if (isTopLevelVideoComment && hasCommentedVideo(resolvedBvid)) {
            throw new Error(`已对该视频 (${resolvedBvid}) 发表过一级评论，已跳过重复评论`);
        }
        const params = {
            type: String(type || 1),
            oid: resolvedOid,
            message: msg,
            plat: '1',
            csrf: cred.bili_jct,
        };
        if (resolvedRoot)
            params.root = resolvedRoot;
        if (resolvedParent)
            params.parent = resolvedParent;
        const imgPath = Buffer.isBuffer(imagePath) ? imagePath : String(imagePath || '').trim();
        if (imgPath) {
            const pic = await uploadImage(imgPath);
            params.pictures = JSON.stringify([
                {
                    img_src: pic.image_url,
                    img_width: pic.image_width,
                    img_height: pic.image_height,
                    img_size: pic.img_size,
                },
            ]);
        }
        const signedQuery = signWbi(params, nav.data.wbi_img, now());
        const wRidMatch = signedQuery.match(/(?:^|&)w_rid=([^&]+)/);
        const wtsMatch = signedQuery.match(/(?:^|&)wts=([^&]+)/);
        const postUrl = wRidMatch && wtsMatch
            ? `${API_ORIGIN}/x/v2/reply/add?w_rid=${wRidMatch[1]}&wts=${wtsMatch[1]}`
            : `${API_ORIGIN}/x/v2/reply/add`;
        const referer = resolvedBvid
            ? `https://www.bilibili.com/video/${resolvedBvid}/`
            : 'https://www.bilibili.com/';
        const headers = {
            ...(await buildHeaders(cred, referer)),
            origin: 'https://www.bilibili.com',
            'content-type': 'application/x-www-form-urlencoded',
        };
        assertNotBanned();
        await throttle();
        const res = await fetchImpl(postUrl, {
            method: 'POST',
            headers,
            body: new URLSearchParams(params).toString(),
            signal: AbortSignal.timeout(20_000),
        });
        if (res.status === 412 || res.status === 429) {
            await discardResponse(res);
            handleBiliWriteOrPollFailure(res, null, 'B站评论发送');
        }
        const j = await readResponseExactJson(res).catch(() => ({}));
        handleBiliWriteOrPollFailure(res, j, 'B站评论发送');
        if (!res.ok || j?.code !== 0) {
            throw new Error(`评论发送失败：${j?.message || `HTTP ${res.status} code=${j?.code}`}`);
        }
        banState.streak = 0;
        const rpid = String(j?.data?.rpid_str ?? j?.data?.rpid ?? '');
        incrementCommentQuota();
        if (isTopLevelVideoComment) {
            markCommentedVideo(resolvedBvid);
        }
        return {
            ok: true,
            rpid,
            oid: resolvedOid,
            bvid: resolvedBvid,
            url: resolvedBvid && rpid ? `https://www.bilibili.com/video/${resolvedBvid}/#reply${rpid}` : '',
        };
    }
    return sendComment;
}
function createPoller(services) {
    const { loadStoredCred, banState, now, cursorFile, getDmHistory, getInbox } = services;
    // ── 后台增量轮询（带游标基线防历史重放） ───────────────────────────────────
    async function pollNewEvents(biliCfg = {}) {
        const cfg = normalizeBiliConfig(biliCfg);
        if (!cfg.enabled)
            return { dms: [], mentions: [] };
        const cred = loadStoredCred();
        if (!cred || banState.until > now())
            return { dms: [], mentions: [] };
        const cursors = readJsonSafe(cursorFile(), {
            dm: {},
            inbox: { initialized: false, lastTs: 0, seenIds: [] },
        }) || {
            dm: {},
            inbox: { initialized: false, lastTs: 0, seenIds: [] },
        };
        cursors.dm = cursors.dm && typeof cursors.dm === 'object' ? cursors.dm : {};
        cursors.inbox =
            cursors.inbox && typeof cursors.inbox === 'object'
                ? cursors.inbox
                : { initialized: false, lastTs: 0, seenIds: [] };
        let dirty = false;
        const newDms = [];
        const newMentions = [];
        if (cfg.listenDm) {
            const watchMids = new Set([cfg.ownerMid, ...cfg.allowMids].filter((x) => SAFE_MID_RE.test(x)));
            for (const mid of watchMids) {
                if (cred.mid && mid === cred.mid)
                    continue;
                try {
                    const hist = await getDmHistory(mid, { limit: 20 });
                    const incoming = hist.messages.filter((m) => m.sender === mid);
                    const cur = cursors.dm[mid];
                    if (!cur || typeof cur.lastTs !== 'number') {
                        // 首次为该 UID 建立静默游标基线：严格以服务端现有消息的最大时间戳为准（空会话设为 0），
                        // 防止用户本机时钟快于 B 站服务器时钟时漏掉开启监听后刚收到的新消息！
                        const maxTs = incoming.reduce((acc, m) => Math.max(acc, m.ts), 0);
                        cursors.dm[mid] = {
                            lastTs: maxTs,
                            seenKeys: incoming.slice(-30).map((m) => m.key),
                        };
                        dirty = true;
                        continue;
                    }
                    const seenSet = new Set(Array.isArray(cur.seenKeys) ? cur.seenKeys : []);
                    const fresh = incoming.filter((m) => m.ts > cur.lastTs || (m.ts === cur.lastTs && !seenSet.has(m.key)));
                    if (fresh.length > 0) {
                        for (const m of fresh) {
                            newDms.push({ talkerMid: mid, ...m });
                            seenSet.add(m.key);
                            if (m.ts > cur.lastTs)
                                cur.lastTs = m.ts;
                        }
                        cur.seenKeys = [...seenSet].slice(-50);
                        dirty = true;
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('bili-client:fallback:pollNewEvents.getDmHistory', cause);
                }
            }
        }
        if (cfg.listenMentions) {
            try {
                const allowSet = new Set([cfg.ownerMid, ...cfg.allowMids].filter(Boolean));
                if (allowSet.size > 0) {
                    const inbox = await getInbox({ kind: 'all', limit: 15 });
                    const selfMid = cred.mid || '';
                    const relevant = inbox.items.filter((it) => it.mid && it.mid !== selfMid && allowSet.has(it.mid));
                    if (!cursors.inbox.initialized) {
                        const maxTs = relevant.reduce((acc, it) => Math.max(acc, it.ts), 0);
                        cursors.inbox = {
                            initialized: true,
                            lastTs: maxTs,
                            seenIds: relevant.slice(0, 30).map((it) => `${it.kind}:${it.id}`),
                        };
                        dirty = true;
                    }
                    else {
                        const seenSet = new Set(Array.isArray(cursors.inbox.seenIds) ? cursors.inbox.seenIds : []);
                        const fresh = relevant
                            .filter((it) => {
                            const uidKey = `${it.kind}:${it.id}`;
                            return (it.ts > cursors.inbox.lastTs || (it.ts === cursors.inbox.lastTs && !seenSet.has(uidKey)));
                        })
                            .reverse();
                        if (fresh.length > 0) {
                            for (const it of fresh) {
                                newMentions.push(it);
                                seenSet.add(`${it.kind}:${it.id}`);
                                if (it.ts > cursors.inbox.lastTs)
                                    cursors.inbox.lastTs = it.ts;
                            }
                            cursors.inbox.seenIds = [...seenSet].slice(-80);
                            dirty = true;
                        }
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('bili-client:fallback:pollNewEvents.Set', cause);
            }
        }
        if (dirty) {
            try {
                atomicWriteSecretJson(cursorFile(), cursors);
            }
            catch (error) {
                recordOperationFailure('bili.cache', 'saveCursor', error);
            }
        }
        return { dms: newDms, mentions: newMentions };
    }
    return pollNewEvents;
}
function createRoamPicker(services, readVideo) {
    const { now, roamFile, banState, searchVideos } = services;
    /**
     * 0-Token 本地静默选题器：
     * 仅在作息时间窗内且未超日配额时搜索候选，过滤黑名单与历史已读视频后，
     * 预先提取好字幕 + 热评 + 九宫格雪碧图，最后一次性交付给上层唤醒大模型（绝不空转烧 Token，绝不自动点赞）。
     */
    async function runSilentRoamPick(biliCfg = {}, { force = false } = {}) {
        const cfg = normalizeBiliConfig(biliCfg);
        if (!force && !cfg.roamEnabled) {
            return { triggered: false, reason: 'roam_disabled' };
        }
        const nowDate = new Date(now());
        const todayStr = nowDate.toLocaleDateString('sv-SE');
        if (!force && !isTimeInWindow(cfg.roamWindow, nowDate)) {
            return { triggered: false, reason: 'outside_window' };
        }
        const store = readJsonSafe(roamFile(), { date: todayStr, count: 0, seenBvids: [] }) || {
            date: todayStr,
            count: 0,
            seenBvids: [],
        };
        const usedToday = store.date === todayStr ? Number(store.count) || 0 : 0;
        if (!force && cfg.roamDailyMax > 0 && usedToday >= cfg.roamDailyMax) {
            return { triggered: false, reason: 'daily_quota_reached' };
        }
        if (banState.until > now()) {
            return { triggered: false, reason: 'ban_cooldown' };
        }
        const keywords = cfg.roamKeywords.length > 0 ? [...cfg.roamKeywords] : ['哈基米'];
        for (let i = keywords.length - 1; i > 0; i -= 1) {
            const j = Math.floor(Math.random() * (i + 1));
            [keywords[i], keywords[j]] = [keywords[j], keywords[i]];
        }
        const seenSet = new Set(Array.isArray(store.seenBvids) ? store.seenBvids : []);
        const blackLower = cfg.roamBlacklist.map((w) => w.toLowerCase());
        let pickedKw = keywords[0];
        let candidates = [];
        const kwTryList = keywords.slice(0, Math.min(2, keywords.length));
        for (const kw of kwTryList) {
            pickedKw = kw;
            for (let page = 1; page <= 3; page += 1) {
                const searchRes = await searchVideos(kw, { page, limit: 25 });
                const items = Array.isArray(searchRes?.items) ? searchRes.items : [];
                candidates = items.filter((item) => {
                    if (!item.bvid || seenSet.has(item.bvid))
                        return false;
                    const hay = `${item.title} ${item.description || ''}`.toLowerCase();
                    if (blackLower.some((bw) => bw && hay.includes(bw)))
                        return false;
                    return true;
                });
                if (candidates.length > 0 || items.length < 15)
                    break;
            }
            if (candidates.length > 0)
                break;
        }
        if (candidates.length === 0) {
            return { triggered: false, reason: 'no_fresh_candidates', keyword: pickedKw };
        }
        const chosen = candidates[0];
        const detail = await readVideo(chosen.bvid, {
            visual: 'auto',
            maxSubtitleLines: 90,
            maxComments: 8,
        });
        const nextSeen = [...seenSet, chosen.bvid].slice(-600);
        atomicWriteSecretJson(roamFile(), {
            date: todayStr,
            count: usedToday + 1,
            lastRoamAt: nowDate.toISOString(),
            lastBvid: chosen.bvid,
            seenBvids: nextSeen,
            commentedBvids: Array.isArray(store.commentedBvids) ? store.commentedBvids : [],
        });
        return {
            triggered: true,
            keyword: pickedKw,
            video: detail,
            roamUsedToday: usedToday + 1,
        };
    }
    return runSilentRoamPick;
}
export function createBiliActivity(services, readVideo) {
    return {
        sendComment: createCommentSender(services, readVideo),
        pollNewEvents: createPoller(services),
        runSilentRoamPick: createRoamPicker(services, readVideo),
    };
}
