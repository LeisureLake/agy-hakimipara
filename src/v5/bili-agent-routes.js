const ownerKinds = new Set(['console', 'desktop-owner', 'qq-owner', 'bili-owner-dm']);
const ownerOrRoamKinds = new Set([...ownerKinds, 'bili-roam']);
const commentAllowedKinds = new Set([...ownerOrRoamKinds, 'bili-inbox']);
export function dispatchBiliAgent(input) {
    const { req, url, sendJson } = input;
    if (req.method === 'GET' && url.pathname === '/api/bili/agent/status')
        return getBiliAgentStatus(input);
    if (req.method === 'GET' &&
        ['/api/bili/agent/dynamics', '/api/bili/agent/dynamic-comments'].includes(url.pathname))
        return getBiliAgentDynamics(input);
    if (req.method === 'GET' && url.pathname === '/api/bili/agent/video')
        return getBiliAgentVideo(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/agent/video-note')
        return postBiliAgentVideoNote(input);
    if (req.method === 'GET' && url.pathname === '/api/bili/agent/search')
        return getBiliAgentSearch(input);
    if (req.method === 'GET' && url.pathname === '/api/bili/agent/inbox')
        return getBiliAgentInbox(input);
    if (req.method === 'GET' && url.pathname === '/api/bili/agent/dm-history')
        return getBiliAgentDmHistory(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/agent/send-dm')
        return postBiliAgentSendDm(input);
    if (req.method === 'POST' && url.pathname === '/api/bili/agent/send-comment')
        return postBiliAgentSendComment(input);
    sendJson({ ok: false, error: '未知的 B 站智能体接口' }, 404);
    return true;
}
async function getBiliAgentStatus({ rejectIfBiliDisabledOrInvalid, resolveAgentTokenIdentity, ownerOrConsoleKinds, biliClient, bCfg, sendJson, getAllowedBiliMids, }) {
    const caller = rejectIfBiliDisabledOrInvalid();
    if (!caller)
        return true;
    const isFullOwner = typeof resolveAgentTokenIdentity === 'function'
        ? Boolean(caller?.valid && ownerOrConsoleKinds.has(caller.kind))
        : true;
    const isFriend = Boolean(caller?.valid && caller.kind === 'bili-friend-dm' && caller.mid);
    const st = await biliClient.getStatus({
        verifyOnline: false,
        dailyCommentLimit: bCfg.dailyCommentLimit,
    });
    if (isFullOwner) {
        sendJson({
            ok: true,
            loggedIn: st.loggedIn,
            account: st.account ? { mid: st.account.mid, uname: st.account.uname, level: st.account.level } : null,
            ownerMid: bCfg.ownerMid,
            ownerName: bCfg.ownerName,
            allowMids: getAllowedBiliMids(),
            allowSendDm: bCfg.allowSendDm,
            allowPublicComment: bCfg.allowPublicComment,
            quota: st.quota,
            ban: st.ban,
        });
        return true;
    }
    sendJson({
        ok: true,
        loggedIn: st.loggedIn,
        account: isFriend && st.account ? { uname: st.account.uname } : null,
        ...(isFriend ? { selfMid: caller.mid } : {}),
        allowSendDm: bCfg.allowSendDm,
        allowPublicComment: bCfg.allowPublicComment,
        quota: st.quota,
        ban: st.ban,
    });
    return true;
}
async function getBiliAgentDynamics({ rejectIfReadOnlyBiliToolDisabledOrInvalid, bCfg, sendJson, url, biliClient, }) {
    if (!rejectIfReadOnlyBiliToolDisabledOrInvalid('biliReadVideo'))
        return true;
    if (!bCfg.enabled) {
        sendJson({ ok: false, error: 'B 站联动未启用' }, 403);
        return true;
    }
    const q = url.searchParams;
    const options = { limit: Number(q.get('limit')), cacheImages: q.get('cacheImages') === '1' };
    try {
        const result = url.pathname.endsWith('/dynamics')
            ? await biliClient.getUserDynamics(q.get('mid') ?? '', options)
            : await biliClient.readComments(Number(q.get('commentType')), q.get('commentOid') ?? '', {
                ...options,
                query: q.get('query') ?? '',
                picturesOnly: q.get('picturesOnly') === '1',
            });
        sendJson({ ok: true, ...result });
    }
    catch {
        sendJson({ ok: false, error: '动态或评论读取失败，请检查 UID、评论类型和 ID' }, 400);
    }
    return true;
}
async function getBiliAgentVideo({ req, rejectIfReadOnlyBiliToolDisabledOrInvalid, url, biliClient, ownerOrConsoleKinds, sendJson, }) {
    const caller = rejectIfReadOnlyBiliToolDisabledOrInvalid('biliReadVideo');
    if (!caller)
        return true;
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    req.socket?.once?.('close', disconnect);
    try {
        const target = String(url.searchParams.get('target') || url.searchParams.get('bvid') || url.searchParams.get('url') || '').trim();
        const page = Number(url.searchParams.get('page')) || 0;
        const visual = String(url.searchParams.get('visual') || 'native').trim();
        const forceRewatch = url.searchParams.get('forceRewatch') === '1' || url.searchParams.get('forceRewatch') === 'true';
        const includeSubtitles = url.searchParams.get('subtitles') !== '0';
        const includeComments = url.searchParams.get('comments') !== '0';
        const maxSubtitleLines = Number(url.searchParams.get('maxSubLines')) || 120;
        const maxComments = Number(url.searchParams.get('maxComments')) || 10;
        const resVideo = await biliClient.readVideo(target, {
            signal: controller.signal,
            page,
            visual,
            forceRewatch,
            isOwner: ownerOrConsoleKinds.has(caller.kind),
            sessionKey: caller.key || caller.kind || '',
            includeSubtitles,
            includeComments,
            maxSubtitleLines,
            maxComments,
            commentQuery: url.searchParams.get('commentQuery') ?? '',
            picturesOnly: url.searchParams.get('picturesOnly') === '1',
            cacheImages: url.searchParams.get('cacheImages') === '1',
        });
        sendJson(resVideo);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    finally {
        req.socket?.off?.('close', disconnect);
    }
    return true;
}
async function postBiliAgentVideoNote({ rejectIfReadOnlyBiliToolDisabledOrInvalid, readBody, biliClient, sendJson, }) {
    const caller = rejectIfReadOnlyBiliToolDisabledOrInvalid('biliReadVideo');
    if (!caller)
        return true;
    try {
        const body = await readBody();
        const target = String(body?.target || body?.bvid || body?.url || '').trim();
        const page = Number(body?.page) || 0;
        const note = String(body?.note || body?.watchNote || body?.saveNote || '').trim();
        const title = String(body?.title || '').trim();
        const saved = await biliClient.saveVideoWatchNote(target, {
            page,
            note,
            title,
            sessionKey: caller.key || caller.kind || '',
        });
        sendJson(saved);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function getBiliAgentSearch({ rejectIfReadOnlyBiliToolDisabledOrInvalid, url, biliClient, sendJson, }) {
    const caller = rejectIfReadOnlyBiliToolDisabledOrInvalid('biliSearchVideos');
    if (!caller)
        return true;
    try {
        const kw = String(url.searchParams.get('keyword') || url.searchParams.get('query') || url.searchParams.get('q') || '').trim();
        const page = Number(url.searchParams.get('page')) || 1;
        const limit = Number(url.searchParams.get('limit')) || 10;
        const resSearch = await biliClient.searchVideos(kw, { page, limit });
        sendJson(resSearch);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function getBiliAgentInbox({ resolveBiliCaller, sendJson, url, biliClient }) {
    const caller = resolveBiliCaller();
    if (!caller?.valid || !ownerKinds.has(caller.kind)) {
        sendJson({ ok: false, error: '该账号级收件箱接口仅主人会话可用，白名单好友及公开群禁止访问' }, 403);
        return true;
    }
    try {
        const kind = String(url.searchParams.get('kind') || 'all');
        const limit = Number(url.searchParams.get('limit')) || 15;
        const resInbox = await biliClient.getInbox({ kind, limit });
        sendJson(resInbox);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function getBiliAgentDmHistory({ resolveBiliCaller, sendJson, url, bCfg, getAllowedBiliMids, biliClient, }) {
    const caller = resolveBiliCaller();
    const isOwnerCaller = caller?.valid && ownerKinds.has(caller.kind);
    const isFriendDmCaller = caller?.valid && caller.kind === 'bili-friend-dm' && Boolean(caller.mid);
    if (!isOwnerCaller && !isFriendDmCaller) {
        sendJson({ ok: false, error: '该私信记录接口仅主人或对应白名单好友私信会话可用' }, 403);
        return true;
    }
    try {
        const rawMid = String(url.searchParams.get('mid') || '').trim();
        if (isFriendDmCaller && rawMid && rawMid !== caller.mid) {
            sendJson({
                ok: false,
                error: `权限拒绝：好友私信会话 (UID:${caller.mid}) 禁止读取其他 UID 的私信记录`,
            }, 403);
            return true;
        }
        const talkerMid = isFriendDmCaller ? caller.mid : rawMid || String(bCfg.ownerMid || '').trim();
        const allowedMids = getAllowedBiliMids();
        if (!allowedMids.includes(talkerMid)) {
            sendJson({ ok: false, error: `目标 UID (${talkerMid || '空'}) 不在允许的 B 站私信白名单内` }, 403, {
                safeError: true,
            });
            return true;
        }
        const limit = Number(url.searchParams.get('limit')) || 20;
        const resHist = await biliClient.getDmHistory(talkerMid, { limit });
        await biliClient.cacheDmPictures?.(resHist.messages || []);
        if (resHist.messages?.some((m) => 'localImagePath' in m && m.localImagePath)) {
            resHist.imageHint = '用 read_file(Path=localImagePath) 查看缓存的私信图片';
        }
        sendJson(resHist);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
function dmRejectionMessage({ hasLiveTok, guard }) {
    const detail = hasLiveTok || guard.reason === 'token_fragment' ? '或会话令牌' : `（${guard.reason || 'sensitive_pattern'}）`;
    return `安全审计拦截：消息包含疑似敏感凭据${detail}，已拒绝外发`;
}
async function postBiliAgentSendDm({ resolveBiliCaller, req, bCfg, sendJson, readBody, guardOutbound, SENSITIVE_RE, resolveBiliStickerFilePath, biliClient, getAllowedBiliMids, redactSensitiveText, redactKnownTokensOnly, log, appendActivity, }) {
    const caller = resolveBiliCaller();
    const externalReply = req.headers['x-hakimi-external-turn'] === '1';
    const isUnauthorizedExternalReply = () => (externalReply &&
        (!caller?.valid ||
            !['bili-owner-dm', 'bili-friend-dm'].includes(caller.kind) ||
            !caller.mid ||
            !bCfg.enabled ||
            !bCfg.listenDm));
    if (isUnauthorizedExternalReply()) {
        sendJson({ ok: false, error: '备用模型只可回复已授权的当前 B 站私信' }, 403);
        return true;
    }
    const isOwnerOrRoam = caller?.valid && ownerOrRoamKinds.has(caller.kind);
    const isFriendDmCaller = caller?.valid && caller.kind === 'bili-friend-dm' && Boolean(caller.mid);
    const isOwnerInboxCaller = caller?.valid && caller.kind === 'bili-inbox' && Boolean(bCfg.ownerMid && caller.mid === bCfg.ownerMid);
    if (!isOwnerOrRoam && !isFriendDmCaller && !isOwnerInboxCaller) {
        sendJson({ ok: false, error: '该私信发送接口仅主人或对应白名单好友私信会话可用' }, 403);
        return true;
    }
    try {
        if (!bCfg.allowSendDm) {
            sendJson({ ok: false, error: '控制台当前已关闭「允许哈基米发送 B 站私信」开关' }, 403, {
                safeError: true,
            });
            return true;
        }
        const body = await readBody();
        const rawToMid = String(body?.toMid || '').trim();
        if (externalReply && (rawToMid !== caller.mid || body?.stickerId)) {
            sendJson({ ok: false, error: '备用模型仅可向当前私信对象发送文本' }, 403);
            return true;
        }
        if (isFriendDmCaller && rawToMid && rawToMid !== caller.mid) {
            sendJson({
                ok: false,
                error: `权限拒绝：好友私信会话 (UID:${caller.mid}) 仅可回复当前好友，禁止发往其他 UID`,
            }, 403);
            return true;
        }
        if (isOwnerInboxCaller && rawToMid && rawToMid !== bCfg.ownerMid) {
            sendJson({ ok: false, error: '权限拒绝：评论通知会话仅允许向主人 UID 发送私信' }, 403);
            return true;
        }
        const toMid = isFriendDmCaller
            ? caller.mid
            : isOwnerInboxCaller
                ? String(bCfg.ownerMid).trim()
                : rawToMid || String(bCfg.ownerMid || '').trim();
        const textMsg = String(body?.text || '').trim();
        if (externalReply && (!textMsg || textMsg.length > 500)) {
            sendJson({ ok: false, error: '备用模型私信正文必须为 1–500 字' }, 400);
            return true;
        }
        if (textMsg) {
            const audit = guardOutbound(textMsg);
            const { hasLiveTok, guard: dmGuard } = audit;
            if (!dmGuard.allowed || SENSITIVE_RE.test(textMsg) || hasLiveTok) {
                sendJson({
                    ok: false,
                    error: dmRejectionMessage(audit),
                }, 403, { safeError: true });
                return true;
            }
        }
        const stickerId = String(body?.stickerId ?? '').trim();
        const stickerPath = stickerId ? await resolveBiliStickerFilePath(stickerId) : '';
        if (stickerId && !stickerPath) {
            sendJson({ ok: false, error: `未找到表情包 ID: ${stickerId}` }, 400, { safeError: true });
            return true;
        }
        const r = await biliClient.sendDm({
            toMid,
            text: textMsg,
            imagePath: stickerPath,
            allowedMids: getAllowedBiliMids(),
        });
        const safeSnippet = redactSensitiveText(redactKnownTokensOnly(textMsg.slice(0, 60)));
        log(`[bili] 哈基米向 UID:${toMid} 发送 B 站私信: ${safeSnippet}${stickerPath ? ' [+表情包]' : ''}`);
        appendActivity(`B站私信 → UID:${toMid}：${safeSnippet}${stickerPath ? ' [+表情]' : ''}`);
        sendJson(r);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
async function postBiliAgentSendComment({ resolveBiliCaller, sendJson, bCfg, readBody, guardOutbound, SENSITIVE_RE, resolveBiliStickerFilePath, biliClient, redactSensitiveText, redactKnownTokensOnly, log, appendActivity, }) {
    const caller = resolveBiliCaller();
    if (!caller?.valid || !commentAllowedKinds.has(caller.kind)) {
        sendJson({
            ok: false,
            error: '该评论接口仅主人会话、B站评论通知或漫游会话可用，好友私信及公开群禁止访问',
        }, 403);
        return true;
    }
    try {
        if (!bCfg.allowPublicComment) {
            sendJson({
                ok: false,
                error: '控制台默认关闭了「允许发表公开 B 站评论/回复」，如需使用请让主人在「B站接入」页开启',
            }, 403, { safeError: true });
            return true;
        }
        const body = await readBody();
        if (caller.kind === 'bili-inbox' || caller.kind === 'bili-roam') {
            const bindings = Array.isArray(caller.allowedCommentTargets) ? caller.allowedCommentTargets : [];
            const reqBvid = String(body?.bvid || '').trim();
            const reqOid = String(body?.oid || '').trim();
            const reqType = Number(body?.type ?? 1) || 1;
            const reqRoot = String(body?.root || '').trim();
            const reqParent = String(body?.parent || '').trim();
            const matchedBinding = bindings.some((t) => {
                if (!t || (!t.bvid && !t.oid))
                    return false;
                const tBvid = String(t.bvid || '').trim();
                const tOid = String(t.oid || '').trim();
                if (!reqBvid && !reqOid)
                    return false;
                if (reqBvid && (!tBvid || reqBvid.toLowerCase() !== tBvid.toLowerCase()))
                    return false;
                if (reqOid && (!tOid || reqOid !== tOid))
                    return false;
                if (Number(t.type || 1) !== reqType)
                    return false;
                if (!t.allowTopLevel) {
                    if (t.parent && reqParent !== String(t.parent))
                        return false;
                    if (t.root && reqRoot !== String(t.root))
                        return false;
                }
                return true;
            });
            if (!matchedBinding) {
                sendJson({ ok: false, error: '权限拒绝：评论通知/漫游会话仅允许回复触发本次唤醒的目标稿件与楼层' }, 403);
                return true;
            }
        }
        const msg = String(body?.message || '').trim();
        if (msg) {
            const { hasLiveTok, guard: cmtGuard } = guardOutbound(msg);
            if (!cmtGuard.allowed || SENSITIVE_RE.test(msg) || hasLiveTok) {
                sendJson({
                    ok: false,
                    error: `安全审计拦截：评论包含疑似敏感凭据${hasLiveTok || cmtGuard.reason === 'token_fragment' ? '或会话令牌' : `（${cmtGuard.reason || 'sensitive_pattern'}）`}，已拒绝发送`,
                }, 403, { safeError: true });
                return true;
            }
        }
        const stickerId = String(body?.stickerId ?? '').trim();
        const stickerPath = stickerId ? await resolveBiliStickerFilePath(stickerId) : '';
        if (stickerId && !stickerPath) {
            sendJson({ ok: false, error: `未找到表情包 ID: ${stickerId}` }, 400, { safeError: true });
            return true;
        }
        const r = await biliClient.sendComment({
            bvid: body?.bvid ?? '',
            oid: body?.oid ?? '',
            type: body?.type ?? 1,
            root: body?.root ?? '',
            parent: body?.parent ?? '',
            message: msg,
            imagePath: stickerPath,
            dailyLimit: bCfg.dailyCommentLimit,
        });
        const safeMsgSnippet = redactSensitiveText(redactKnownTokensOnly(msg.slice(0, 60)));
        log(`[bili] 哈基米发表 B 站评论 (${r.bvid || r.oid} rpid=${r.rpid}): ${safeMsgSnippet}`);
        appendActivity(`B站评论 → ${r.bvid || r.oid} (rpid=${r.rpid})：${safeMsgSnippet}`);
        sendJson(r);
    }
    catch (caught) {
        const err = caught;
        sendJson({ ok: false, error: err?.message ?? String(err) }, 400, { safeError: true });
    }
    return true;
}
