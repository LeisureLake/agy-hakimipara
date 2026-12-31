import path from 'node:path';
import { openPolicy } from '../v5/plugin-services.js';
import { videoPlugin, videoDecision, videoDescription } from '../v5/video-plugin.js';
import { detectIdiomTrigger, normalizeIdiomAnalyzerConfig, parseIdiomAdminCommand, stripLeadingAtMentions } from '../idiom-analyzer.js';
import { planIdiom, reservesIdiomCommand } from '../v5/idiom-plugin.js';
import { extractVideoFromSocialUrl } from '../v5/public-video.js';
import { probeVideoDurationSecViaFfprobe } from '../v5/social-video-format.js';
// Reserve only enabled commands before third-party hooks and the unknown slash guard.
export function reserveBuiltinCommands({ plainContent, idiomCfgEarly, cfg }) {
    const text = stripLeadingAtMentions(plainContent);
    return {
        isBuiltinIdiomSlash: idiomCfgEarly.enabled && reservesIdiomCommand(text),
        isBuiltinVideoSlash: videoPlugin.enabled(cfg.socialV2?.tools) && videoPlugin.reserves(text),
    };
}
export async function handleIdiomAdmin(runtime, input) {
    const { getSelfUserId, sendToQQ, readConfigObject, atomicWriteJson, ROOT } = runtime;
    const { idiomCfgEarly, plainContent, event, isOwner, key, cfg } = input;
    const idiomAdmin = parseIdiomAdminCommand({
        plainContent,
        rawMessage: event.message,
        selfId: event?.self_id ?? getSelfUserId(),
    });
    if (idiomAdmin) {
        if (!isOwner) {
            await sendToQQ(key, '仅主人/管理员可管理成语解析大模型白名单。');
            return true;
        }
        if (idiomAdmin.action === 'list') {
            const list = idiomCfgEarly.llmWhitelist;
            await sendToQQ(key, [
                '📖 成语解析大模型白名单',
                `• 主人默认走大模型：${idiomCfgEarly.ownerAlwaysLlm ? '开启' : '关闭'}`,
                `• 白名单 QQ（${list.length}）：${list.length ? list.join('、') : '空'}`,
                '• 用法：/成语加白 @某人 或 QQ号；/成语移白 @某人 或 QQ号',
            ].join('\n'));
            return true;
        }
        if (!idiomAdmin.qqIds.length) {
            await sendToQQ(key, `用法：/成语${idiomAdmin.action === 'add' ? '加白' : '移白'} @某人 或 QQ号（支持同时 @ 多人）`);
            return true;
        }
        const curList = [...idiomCfgEarly.llmWhitelist];
        const curSet = new Set(curList);
        const changed = [];
        let nextList;
        if (idiomAdmin.action === 'add') {
            for (const uid of idiomAdmin.qqIds) {
                if (!curSet.has(uid)) {
                    curSet.add(uid);
                    curList.push(uid);
                    changed.push(uid);
                }
            }
            nextList = curList;
        }
        else {
            const removeSet = new Set(idiomAdmin.qqIds);
            for (const uid of idiomAdmin.qqIds) {
                if (curSet.has(uid))
                    changed.push(uid);
            }
            nextList = curList.filter((uid) => !removeSet.has(uid));
        }
        const nextIdiomCfg = normalizeIdiomAnalyzerConfig({ ...idiomCfgEarly, llmWhitelist: nextList }, idiomCfgEarly);
        try {
            if (typeof readConfigObject === 'function' && typeof atomicWriteJson === 'function') {
                const configFile = path.join(ROOT, 'config.json');
                const diskCfg = readConfigObject(configFile);
                diskCfg.socialV2 = diskCfg.socialV2 && typeof diskCfg.socialV2 === 'object' ? diskCfg.socialV2 : {};
                diskCfg.socialV2.idiomAnalyzer = nextIdiomCfg;
                atomicWriteJson(configFile, diskCfg);
            }
            cfg.socialV2 = cfg.socialV2 && typeof cfg.socialV2 === 'object' ? cfg.socialV2 : {};
            cfg.socialV2.idiomAnalyzer = nextIdiomCfg;
            const actLabel = idiomAdmin.action === 'add' ? '加入' : '移出';
            const summary = changed.length
                ? `✅ 已${actLabel}成语解析大模型白名单（已同步控制台配置）：${changed.join('、')}\n当前共 ${nextList.length} 人。`
                : `ℹ️ 无需变更（目标 QQ ${idiomAdmin.action === 'add' ? '已在' : '不在'}白名单中）。当前共 ${nextList.length} 人。`;
            await sendToQQ(key, summary);
        }
        catch (err) {
            await sendToQQ(key, `保存成语白名单失败：${err instanceof Error ? err.message : err}`);
        }
        return true;
    }
    return false;
}
async function sendVideo({ getWhaleWechatAdapter, sendExtractedVideoV2 }, { key, incomingChannel, event }, videoPath, description) {
    const { captionLine } = description;
    const whaleAdapter = typeof getWhaleWechatAdapter === 'function' ? getWhaleWechatAdapter() : null;
    if (incomingChannel === 'wechat' && whaleAdapter?.isTransportReady?.()) {
        await whaleAdapter.enqueueFileSend(key, videoPath, {
            fileName: description.fileName,
        });
        const caption = captionLine;
        return () => whaleAdapter.enqueueAsyncTextMessage(key, caption);
    }
    else if (typeof sendExtractedVideoV2 === 'function') {
        await sendExtractedVideoV2(key, videoPath, {
            ai: false,
            caption: captionLine,
            replyToMessageId: event.message_id ?? event.msg_id ?? null,
        });
    }
    else {
        throw new Error('当前通道未挂载视频发送器');
    }
    return undefined;
}
export async function tryVideo(runtime, input, extract = extractVideoFromSocialUrl) {
    const { prepareDirectReply, publicVideoResolver, STATE_DIR, ROOT, socialVideoFetchFn, socialVideoLookupFn, appendActivity, } = runtime;
    const { cfg, replySegIds, findLocalMsgByMessageIdEarly, quotedMetaList, textContent, plainContent, st, key, ticket, sender, } = input;
    if (videoPlugin.enabled(cfg.socialV2?.tools)) {
        const earlyQuotedVid = replySegIds.length > 0 ? findLocalMsgByMessageIdEarly(replySegIds[0]) : null;
        const directVideoCmd = videoPlugin.match(plainContent, quotedMetaList[0]?.text, earlyQuotedVid, textContent);
        if (directVideoCmd?.matched) {
            const reply = prepareDirectReply(key, st);
            const policy = await openPolicy(runtime.extensionManager, 'video-extractor');
            const stale = () => ticket.recalled || policy === null || (policy && !policy.current());
            if (stale())
                return true;
            const decision = policy ? await videoDecision(policy, plainContent, directVideoCmd.url) : videoPlugin.help;
            if (stale() || decision === null)
                return true;
            if (!directVideoCmd.url) {
                await reply.send(decision);
                return true;
            }
            let extracted, captionLine;
            let queueCaption;
            try {
                extracted = await extract(directVideoCmd.url, {
                    ...(publicVideoResolver ? { resolver: publicVideoResolver } : {}),
                    probeDurationFn: probeVideoDurationSecViaFfprobe,
                    stateDir: STATE_DIR || path.join(ROOT, 'state'),
                    ffmpegPath: process.env.FFMPEG_PATH || cfg.socialV2?.voice?.ffmpegPath || '',
                    fetchFn: socialVideoFetchFn || null,
                    lookupFn: socialVideoLookupFn || undefined,
                });
                if (stale())
                    return true;
                const description = policy ? await videoDescription(policy, extracted) : videoPlugin.describe(extracted);
                if (!description || stale())
                    return true;
                captionLine = description.captionLine;
                queueCaption = await sendVideo(runtime, input, extracted.filePath, description);
            }
            catch (err) {
                if (stale())
                    return true;
                await reply.send(videoPlugin.failure(err));
                return true;
            }
            // Delivery already succeeded. A local write failure must never trigger another reply.
            reply.commit(`[已提取并发送${extracted.platform}视频] ${captionLine}`);
            appendActivity(`${key} [video_extract] ${sender} 0-Token 提取 ${extracted.platform} 视频`);
            if (!stale())
                queueCaption?.();
            return true;
        }
    }
    return false;
}
export async function tryIdiom(runtime, input) {
    const { prepareDirectReply, saveSocialV2State, idiomHistoryStore, appendActivity, pendingIdiomByKey, scheduleWakeV2 } = runtime;
    const { cfg, replySegIds, findLocalMsgByMessageIdEarly, quotedMetaList, plainContent, textContent, key, isOwner, event, isAtOnlyGroup, explicitAtSelfForRepeat, st, sender, } = input;
    const idiomCfg = normalizeIdiomAnalyzerConfig(cfg.socialV2?.idiomAnalyzer ?? {});
    if (idiomCfg.enabled) {
        const earlyQuotedMsg = replySegIds.length > 0 ? findLocalMsgByMessageIdEarly(replySegIds[0]) : null;
        const idiomQuotedText = String(quotedMetaList[0]?.text || earlyQuotedMsg?.plain || earlyQuotedMsg?.text || '').trim();
        const idiomTrigger = detectIdiomTrigger({
            plainContent,
            textContent,
            quotedText: idiomQuotedText,
            config: idiomCfg,
            sessionKey: key,
            isOwner,
            userId: String(event.user_id),
            atOnly: isAtOnlyGroup,
            explicitAtBot: explicitAtSelfForRepeat,
        });
        if (!idiomTrigger.triggered)
            return false;
        if (input.ticket.recalled)
            return true;
        // Capture the read watermark before dictionary I/O can admit later messages.
        const reply = idiomTrigger.useLlm ? null : prepareDirectReply(key, st);
        const policy = await openPolicy(runtime.extensionManager, 'idiom-analyzer');
        if (policy === null || input.ticket.recalled)
            return true;
        const plan = await planIdiom(idiomTrigger, idiomCfg, sender, policy);
        if (input.ticket.recalled || (policy && !policy.current()))
            return true;
        if (plan.kind === 'none')
            return !!policy;
        if (plan.kind === 'help') {
            await reply?.send(plan.text);
            return true;
        }
        if (plan.kind === 'local') {
            if (!(await reply?.send(plan.text, plan.forward)))
                return true;
        }
        else {
            pendingIdiomByKey?.set(key, { ...plan.pending, at: Date.now() });
        }
        idiomHistoryStore?.addRecord({ ...plan.history, sessionKey: key, userId: event.user_id });
        if (plan.kind === 'llm') {
            st.bootstrapSent = true;
            saveSocialV2State({ key });
            scheduleWakeV2(key, 'idiom_analyze');
        }
        appendActivity(`${key} ${plan.activity}`);
        return true;
    }
    return false;
}
