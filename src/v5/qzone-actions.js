import { cleanShortText, parseQzoneJsonp, isAllowedQzoneImagePath } from './qzone-content.js';
export function evaluatePostLimits(cfg, ledger, nowMs) {
    if (!cfg.enabled) {
        return {
            ok: false,
            statusCode: 403,
            reason: 'disabled',
            error: '物理关闭拦截：QQ 空间功能总开关当前处于关闭状态',
        };
    }
    if (ledger.pausedReason) {
        return {
            ok: false,
            statusCode: 409,
            paused: true,
            reason: 'circuit_breaker',
            error: `QQ 空间外发已熔断暂停：${ledger.pausedReason}`,
        };
    }
    if (ledger.posts >= cfg.dailyPostLimit) {
        return {
            ok: false,
            statusCode: 429,
            reason: 'daily_limit',
            error: `今日发布空间说说已达配额上限 (${ledger.posts}/${cfg.dailyPostLimit})`,
        };
    }
    if (cfg.minPostIntervalMin > 0 && ledger.lastPostAt > 0) {
        const elapsedMin = (nowMs - ledger.lastPostAt) / 60_000;
        if (elapsedMin < cfg.minPostIntervalMin) {
            const waitMin = Math.max(1, Math.ceil(cfg.minPostIntervalMin - elapsedMin));
            return {
                ok: false,
                statusCode: 429,
                reason: 'cooldown',
                error: `说说发布间隔冷却中，请等待约 ${waitMin} 分钟后再发`,
            };
        }
    }
    return null;
}
// Only the publisher needs a full ledger in a rejection response.
function checkPostLimits(cfg, ledger, nowMs, getLedgerSummary) {
    const blocked = evaluatePostLimits(cfg, ledger, nowMs);
    return blocked?.statusCode === 429 ? { ...blocked, ledger: getLedgerSummary(nowMs) } : blocked;
}
function preparePost(services, content, imagePaths) {
    const { validateOutboundQzoneText, rootDir, codeRoot } = services;
    const textCheck = validateOutboundQzoneText(content, 800);
    if (!textCheck.ok) {
        return {
            ok: false,
            statusCode: 400,
            reason: textCheck.reason || 'invalid_content',
            error: textCheck.error,
        };
    }
    const cleanImages = (Array.isArray(imagePaths) ? imagePaths : [])
        .map((p) => String(p || '').trim())
        .filter(Boolean)
        .slice(0, 9);
    for (const imgPath of cleanImages) {
        if (!isAllowedQzoneImagePath(imgPath, { rootDir, codeRoot })) {
            return {
                ok: false,
                statusCode: 403,
                reason: 'forbidden_image_path',
                error: '安全边界拒绝：空间配图仅允许使用 AGY 生图工作室、会话媒体缓存或内置素材目录中的图片',
            };
        }
    }
    return { textCheck, cleanImages };
}
function createReceiptReader({ invalidateCookieCache, saveState, getLedgerSummary, }) {
    function rejectPublication(code, message, ledger, nowMs) {
        if (code === -3000)
            invalidateCookieCache();
        if (code === -10001 || /验证|频繁|安全/.test(String(message || ''))) {
            ledger.pausedReason = cleanShortText(message || '空间接口触发风控或验证码，已自动熔断暂停', 200);
            saveState();
        }
        return {
            ok: false,
            statusCode: ledger.pausedReason ? 409 : 400,
            paused: Boolean(ledger.pausedReason),
            reason: code === -3000 ? 'cookie_expired' : 'publish_failed',
            error: cleanShortText(message || `发布说说失败 (code=${code})`, 160),
            ledger: getLedgerSummary(nowMs),
        };
    }
    function deliveryUnconfirmed(resp, tid, rawCode) {
        if (resp.status === 408 || resp.status >= 500)
            return true;
        return resp.ok && !tid && !Number.isFinite(Number(rawCode ?? NaN));
    }
    return async function readPublishReceipt(resp, ledger, nowMs, scheduled) {
        const parsed = parseQzoneJsonp(await resp.text());
        const rawCode = parsed?.code ?? parsed?.subcode;
        const code = Number(rawCode ?? -1);
        const tid = String(parsed?.tid || parsed?.t1_tid || '').trim();
        if (scheduled && deliveryUnconfirmed(resp, tid, rawCode)) {
            return { ok: false, uncertain: true, reason: 'unconfirmed_publish', error: '空间未确认定时发布结果' };
        }
        if (!resp.ok || (code !== 0 && !tid)) {
            return rejectPublication(code, parsed?.message, ledger, nowMs);
        }
        return { ok: true, tid };
    };
}
function createPublisher(services) {
    const { normalizeQzoneConfig, getConfig, ensureLedgerToday, getLedgerSummary, resolveCredentials, callWebhookGateway, uploadSingleImageToQzone, fetchImpl, buildQzoneHeaders, saveState, trackFeedForReplies, pushLedgerRecord, log, } = services;
    const readPublishReceipt = createReceiptReader(services);
    async function publishEmotion({ content = '', imagePaths = [], isAutonomous = false, markAutoDate = false } = {}, nowMs = Date.now(), expectedAccount) {
        const cfg = normalizeQzoneConfig(getConfig());
        const ledger = ensureLedgerToday(nowMs);
        const blocked = checkPostLimits(cfg, ledger, nowMs, getLedgerSummary);
        if (blocked)
            return blocked;
        const prepared = preparePost(services, content, imagePaths);
        if (!prepared.textCheck)
            return prepared;
        const { textCheck, cleanImages } = prepared;
        const creds = await resolveCredentials();
        if (!creds.ok)
            return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
        const account = creds.uin || (creds.mode === 'webhook' ? creds.webhookUrl : '');
        if (expectedAccount && expectedAccount !== account) {
            return { ok: false, reason: 'account_changed', error: '空间账号已变化，已取消定时发布' };
        }
        let tid = '';
        if (creds.mode === 'webhook') {
            const wh = await callWebhookGateway(creds.webhookUrl, {
                action: 'publish',
                content: textCheck.text,
                imagePaths: cleanImages,
            }, isAutonomous && markAutoDate);
            if (!wh.ok)
                return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
            tid = String(wh.tid || `wh_${nowMs}`);
        }
        else {
            const uploaded = [];
            for (const imgPath of cleanImages)
                uploaded.push(await uploadSingleImageToQzone(imgPath, creds));
            const richType = uploaded.length ? '1' : '';
            const form = new URLSearchParams({
                syn_tweet_verson: '1',
                paramstr: '1',
                pic_template: uploaded.length > 1 ? `tpl-${uploaded.length}-1` : '',
                richtype: richType,
                richval: richType ? uploaded.map((u) => u.richval).join('\t') : '',
                special_url: '',
                subrichtype: richType,
                con: textCheck.text,
                feedversion: '1',
                ver: '1',
                ugc_right: '1',
                to_sign: '0',
                hostuin: creds.uin,
                code_version: '1',
                format: 'json',
                qzreferrer: `https://user.qzone.qq.com/${creds.uin}`,
            });
            if (richType) {
                const bos = uploaded.map((u) => u.bo).filter(Boolean);
                if (bos.length > 0) {
                    const joinedBo = bos.join(',');
                    form.set('pic_bo', `${joinedBo}\t${joinedBo}`);
                }
            }
            const pubUrl = `https://user.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_publish_v6?&g_tk=${creds.gtk}`;
            const resp = await fetchImpl(pubUrl, {
                method: 'POST',
                headers: {
                    ...buildQzoneHeaders(creds),
                    'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
                },
                body: form.toString(),
                signal: AbortSignal.timeout(20_000),
            });
            const result = await readPublishReceipt(resp, ledger, nowMs, isAutonomous && markAutoDate);
            if (!result.ok)
                return result;
            tid = result.tid;
        }
        ledger.posts += 1;
        ledger.lastPostAt = nowMs;
        if (tid) {
            ledger.selfPublishedTids.push(tid);
            if (ledger.selfPublishedTids.length > 200)
                ledger.selfPublishedTids = ledger.selfPublishedTids.slice(-200);
            trackFeedForReplies({ tid, hostUin: creds.uin, contentPreview: textCheck.text, isSelfFeed: true }, nowMs);
        }
        if (markAutoDate && !ledger.autoPostedDates.includes(ledger.dateStr)) {
            ledger.autoPostedDates.push(ledger.dateStr);
            if (ledger.autoPostedDates.length > 30)
                ledger.autoPostedDates = ledger.autoPostedDates.slice(-30);
        }
        pushLedgerRecord({
            type: isAutonomous ? 'auto_publish' : 'publish',
            tid,
            imageCount: cleanImages.length,
            preview: textCheck.text.slice(0, 60),
        }, nowMs);
        saveState();
        log(`[qzone] 已发布说说 tid=${tid || 'ok'} (images=${cleanImages.length}, auto=${Boolean(isAutonomous)})`);
        return {
            ok: true,
            tid,
            uin: creds.uin,
            imageCount: cleanImages.length,
            content: textCheck.text,
            ledger: getLedgerSummary(nowMs),
        };
    }
    return publishEmotion;
}
function createLike(services) {
    const { normalizeQzoneConfig, getConfig, ensureLedgerToday, resolveCredentials, callWebhookGateway, buildQzoneHeaders, postQzoneForm, saveState, pushLedgerRecord, getLedgerSummary, } = services;
    async function likeFeed({ tid = '', targetUin = '', unikey = '', curkey = '' } = {}, nowMs = Date.now(), requireAck = false) {
        const cfg = normalizeQzoneConfig(getConfig());
        const ledger = ensureLedgerToday(nowMs);
        if (!cfg.enabled)
            return {
                ok: false,
                statusCode: 403,
                reason: 'disabled',
                error: '物理关闭拦截：QQ 空间总开关已关闭',
            };
        if (ledger.pausedReason)
            return {
                ok: false,
                statusCode: 409,
                paused: true,
                reason: 'circuit_breaker',
                error: `空间外发已熔断：${ledger.pausedReason}`,
            };
        const cleanTid = String(tid || '').trim();
        if (!/^[A-Za-z0-9_-]{4,80}$/.test(cleanTid))
            return { ok: false, statusCode: 400, reason: 'invalid_tid', error: '请提供合法的说说 tid' };
        if (ledger.interactions >= cfg.dailyInteractLimit)
            return {
                ok: false,
                statusCode: 429,
                reason: 'daily_limit',
                error: `今日空间互动已达上限 (${ledger.interactions}/${cfg.dailyInteractLimit})`,
            };
        const creds = await resolveCredentials();
        if (!creds.ok)
            return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
        const hostUin = String(targetUin || creds.uin || '').replace(/\D/g, '') || creds.uin;
        if (creds.mode === 'webhook') {
            const wh = await callWebhookGateway(creds.webhookUrl, { action: 'like', tid: cleanTid, targetUin: hostUin }, requireAck);
            if (!wh.ok)
                return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
        }
        else {
            const defaultMoodRef = `${['ht', 'tp:', '/', '/user.qzone.qq.com'].join('')}/${hostUin}/mood/${cleanTid}`;
            const validKeyUrl = (u) => /^https?:\/\/user\.qzone\.qq\.com\//i.test(String(u || '').trim()) ? String(u).trim() : '';
            const effUnikey = validKeyUrl(unikey) || validKeyUrl(curkey) || defaultMoodRef;
            const effCurkey = validKeyUrl(curkey) || effUnikey;
            const qzRef = buildQzoneHeaders(creds).Referer.replace(/\/main$/, '');
            const r = await postQzoneForm('w.qzone.qq.com/cgi-bin/likes/internal_dolike_app', creds, {
                qzreferrer: qzRef,
                opuin: creds.uin,
                unikey: effUnikey,
                curkey: effCurkey,
                from: '1',
                appid: '311',
                typeid: '0',
                abstime: String(Math.floor(nowMs / 1000)),
                fid: cleanTid,
                active: '0',
                fupdate: '1',
            }, requireAck);
            if (!r.ok) {
                if (r.paused) {
                    ledger.pausedReason = cleanShortText(r.parsed?.message || '空间点赞触发风控或验证码，已自动熔断暂停', 200);
                    saveState();
                }
                return {
                    ok: false,
                    statusCode: ledger.pausedReason ? 409 : 400,
                    paused: Boolean(ledger.pausedReason),
                    reason: 'like_failed',
                    error: cleanShortText(r.parsed?.message || `空间点赞失败 (code=${r.code})`, 140),
                };
            }
        }
        ledger.interactions += 1;
        pushLedgerRecord({ type: 'like', tid: cleanTid, targetUin: hostUin }, nowMs);
        saveState();
        return { ok: true, tid: cleanTid, targetUin: hostUin, ledger: getLedgerSummary(nowMs) };
    }
    return likeFeed;
}
function prepareComment(services, tid, content, nowMs) {
    const { normalizeQzoneConfig, getConfig, ensureLedgerToday, validateOutboundQzoneText } = services;
    const cfg = normalizeQzoneConfig(getConfig());
    const ledger = ensureLedgerToday(nowMs);
    if (!cfg.enabled)
        return {
            ok: false,
            statusCode: 403,
            reason: 'disabled',
            error: '物理关闭拦截：QQ 空间总开关已关闭',
        };
    if (ledger.pausedReason)
        return {
            ok: false,
            statusCode: 409,
            paused: true,
            reason: 'circuit_breaker',
            error: `空间外发已熔断：${ledger.pausedReason}`,
        };
    const cleanTid = String(tid || '').trim();
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(cleanTid))
        return { ok: false, statusCode: 400, reason: 'invalid_tid', error: '请提供合法的说说 tid' };
    const textCheck = validateOutboundQzoneText(content, 240);
    if (!textCheck.ok)
        return {
            ok: false,
            statusCode: 400,
            reason: textCheck.reason || 'invalid_content',
            error: textCheck.error,
        };
    if (ledger.interactions >= cfg.dailyInteractLimit)
        return {
            ok: false,
            statusCode: 429,
            reason: 'daily_limit',
            error: `今日空间互动已达上限 (${ledger.interactions}/${cfg.dailyInteractLimit})`,
        };
    return { ledger, cleanTid, textCheck };
}
function createComment(services) {
    const { resolveCredentials, callWebhookGateway, postQzoneForm, saveState, markCommentReplied, trackFeedForReplies, pushLedgerRecord, getLedgerSummary, } = services;
    async function commentFeed({ tid = '', targetUin = '', content = '', commentId = '', replyUin = '', feedContentPreview = '' } = {}, nowMs = Date.now(), requireAck = false) {
        const check = prepareComment(services, tid, content, nowMs);
        if (!check.textCheck)
            return check;
        const { ledger, cleanTid, textCheck } = check;
        const creds = await resolveCredentials();
        if (!creds.ok)
            return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
        const hostUin = String(targetUin || creds.uin || '').replace(/\D/g, '') || creds.uin;
        const cleanCommentId = String(commentId || '')
            .trim()
            .slice(0, 64);
        const cleanReplyUin = String(replyUin || '').replace(/\D/g, '');
        const isReply = Boolean(cleanCommentId);
        if (creds.mode === 'webhook') {
            const wh = await callWebhookGateway(creds.webhookUrl, {
                action: isReply ? 'reply_comment' : 'comment',
                tid: cleanTid,
                targetUin: hostUin,
                content: textCheck.text,
                ...(isReply ? { commentId: cleanCommentId, replyUin: cleanReplyUin } : {}),
            }, requireAck);
            if (!wh.ok)
                return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
        }
        else {
            const cgiPath = isReply
                ? 'taotao.qzone.qq.com/cgi-bin/emotion_cgi_re_feeds'
                : 'taotao.qzone.qq.com/cgi-bin/emotion_cgi_re_feeds';
            const formPayload = {
                topicId: `${hostUin}_${cleanTid}__1`,
                feedsType: '100',
                inCharset: 'utf-8',
                outCharset: 'utf-8',
                plat: 'qzone',
                source: 'ic',
                hostUin,
                isSignIn: '',
                platformid: '52',
                uin: creds.uin,
                format: 'json',
                ref: 'feeds',
                content: textCheck.text,
                richval: '',
                richtype: '',
                private: '0',
                paramstr: '1',
                qzreferrer: `https://user.qzone.qq.com/${creds.uin}`,
                ...(isReply
                    ? { commentid: cleanCommentId, ...(cleanReplyUin ? { replyuin: cleanReplyUin } : {}) }
                    : {}),
            };
            const r = await postQzoneForm(cgiPath, creds, formPayload, requireAck);
            if (!r.ok) {
                if (r.paused) {
                    ledger.pausedReason = cleanShortText(r.parsed?.message || '空间评论触发风控或验证码，已自动熔断暂停', 200);
                    saveState();
                }
                return {
                    ok: false,
                    statusCode: ledger.pausedReason ? 409 : 400,
                    paused: Boolean(ledger.pausedReason),
                    reason: 'comment_failed',
                    error: cleanShortText(r.parsed?.message || `空间评论失败 (code=${r.code})`, 140),
                };
            }
        }
        ledger.interactions += 1;
        if (isReply) {
            markCommentReplied(cleanCommentId, cleanTid, hostUin, true, nowMs);
        }
        else {
            trackFeedForReplies({
                tid: cleanTid,
                hostUin,
                contentPreview: feedContentPreview,
                myComment: textCheck.text,
                isSelfFeed: hostUin === creds.uin,
            }, nowMs);
        }
        pushLedgerRecord({
            type: isReply ? 'reply_comment' : 'comment',
            tid: cleanTid,
            targetUin: hostUin,
            ...(isReply ? { commentId: cleanCommentId, replyUin: cleanReplyUin } : {}),
            preview: textCheck.text.slice(0, 50),
        }, nowMs);
        saveState();
        return {
            ok: true,
            tid: cleanTid,
            targetUin: hostUin,
            ...(isReply ? { commentId: cleanCommentId, replyUin: cleanReplyUin } : {}),
            content: textCheck.text,
            ledger: getLedgerSummary(nowMs),
        };
    }
    return commentFeed;
}
function createRemoval(services) {
    const { normalizeQzoneConfig, getConfig, ensureLedgerToday, resolveCredentials, callWebhookGateway, buildQzoneHeaders, postQzoneForm, pushLedgerRecord, saveState, getLedgerSummary, } = services;
    async function removeFeed({ tid = '', actorRole = 'owner' } = {}, nowMs = Date.now()) {
        const cfg = normalizeQzoneConfig(getConfig());
        const ledger = ensureLedgerToday(nowMs);
        if (!cfg.enabled)
            return {
                ok: false,
                statusCode: 403,
                reason: 'disabled',
                error: '物理关闭拦截：QQ 空间总开关已关闭',
            };
        const cleanTid = String(tid || '').trim();
        if (!/^[A-Za-z0-9_-]{4,80}$/.test(cleanTid))
            return { ok: false, statusCode: 400, reason: 'invalid_tid', error: '请提供合法的说说 tid' };
        if (actorRole !== 'owner' && !ledger.selfPublishedTids.includes(cleanTid)) {
            return {
                ok: false,
                statusCode: 403,
                reason: 'not_self_published',
                error: '安全限制：非主人调用仅允许撤回近期由哈基米发布的说说',
            };
        }
        const creds = await resolveCredentials();
        if (!creds.ok)
            return { ok: false, statusCode: 400, reason: 'auth_unavailable', error: creds.error };
        if (creds.mode === 'webhook') {
            const wh = await callWebhookGateway(creds.webhookUrl, { action: 'delete', tid: cleanTid });
            if (!wh.ok)
                return { ok: false, statusCode: 502, reason: 'webhook_failed', error: wh.error };
        }
        else {
            const qzRef = buildQzoneHeaders(creds).Referer.replace(/\/main$/, '');
            const cgi = ['taotao.qzone.qq.com', 'cgi-bin', 'emotion_cgi_delete_v6'].join('/');
            const r = await postQzoneForm(cgi, creds, {
                hostuin: creds.uin,
                tid: cleanTid,
                t1_source: '1',
                code_version: '1',
                format: 'json',
                qzreferrer: qzRef,
            });
            if (!r.ok)
                return {
                    ok: false,
                    statusCode: 400,
                    reason: 'delete_failed',
                    error: cleanShortText(r.parsed?.message || `撤回说说失败 (code=${r.code})`, 140),
                };
        }
        ledger.selfPublishedTids = ledger.selfPublishedTids.filter((x) => x !== cleanTid);
        pushLedgerRecord({ type: 'delete', tid: cleanTid }, nowMs);
        saveState();
        return { ok: true, tid: cleanTid, ledger: getLedgerSummary(nowMs) };
    }
    return removeFeed;
}
export function createQzoneActions(services) {
    return {
        publishEmotion: createPublisher(services),
        likeFeed: createLike(services),
        commentFeed: createComment(services),
        removeFeed: createRemoval(services),
    };
}
