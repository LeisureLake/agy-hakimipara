import path from 'node:path';
import { truncateText } from '../md-to-plain.js';
import { buildIdiomLlmDirective, detectIdiomTrigger, formatIdiomHelpText, formatIdiomNotFoundReply, formatLocalIdiomReply, lookupIdiomLocal, normalizeIdiomAnalyzerConfig, parseIdiomAdminCommand, resolveIdiomEntry, stripLeadingAtMentions, } from '../idiom-analyzer.js';
import { extractVideoFromSocialUrl } from '../v5/public-video.js';
import { parseDirectVideoExtractCommand, probeVideoDurationSecViaFfprobe } from '../v5/social-video-format.js';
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
export async function tryVideo(runtime, input, extract = extractVideoFromSocialUrl) {
    const { prepareDirectReply, publicVideoResolver, STATE_DIR, ROOT, socialVideoFetchFn, socialVideoLookupFn, getWhaleWechatAdapter, sendExtractedVideoV2, appendActivity, } = runtime;
    const { cfg, replySegIds, findLocalMsgByMessageIdEarly, quotedMetaList, textContent, plainContent, st, key, ticket, incomingChannel, event, sender, } = input;
    if (cfg.socialV2?.tools?.sendExtractedVideo !== false) {
        const earlyQuotedVid = replySegIds.length > 0 ? findLocalMsgByMessageIdEarly(replySegIds[0]) : null;
        const vidQuotedBlob = [quotedMetaList[0]?.text, earlyQuotedVid?.text, earlyQuotedVid?.plain, textContent].filter(Boolean).join('\n');
        const directVideoCmd = parseDirectVideoExtractCommand(stripLeadingAtMentions(plainContent), vidQuotedBlob);
        if (directVideoCmd?.matched) {
            const reply = prepareDirectReply(key, st);
            if (!directVideoCmd.url) {
                const helpMsg = '🎬 外链视频提取用法：发送「.提取视频 <微博/小红书/抖音/B站/X链接>」，或引用一条带视频链接/卡片的消息回复「.提取视频」，即可免唤醒 0-Token 提取 MP4 视频直发群里。';
                await reply.send(helpMsg);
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
                if (ticket.recalled)
                    return true;
                captionLine = `🎬 ${extracted.platform}视频${extracted.title ? '：' + truncateText(extracted.title, 48) : ''}`;
                const whaleAdapter = typeof getWhaleWechatAdapter === 'function' ? getWhaleWechatAdapter() : null;
                if (incomingChannel === 'wechat' && whaleAdapter?.isTransportReady?.()) {
                    const safeTitle = String(extracted.title || extracted.platform || 'video')
                        .replace(/[\\/:*?"<>|\r\n]+/g, '_')
                        .trim()
                        .slice(0, 48) || 'video';
                    await whaleAdapter.enqueueFileSend(key, extracted.filePath, {
                        fileName: `${safeTitle}.mp4`,
                    });
                    const caption = captionLine;
                    queueCaption = () => whaleAdapter.enqueueAsyncTextMessage(key, caption);
                }
                else if (typeof sendExtractedVideoV2 === 'function') {
                    await sendExtractedVideoV2(key, extracted.filePath, {
                        ai: false,
                        caption: captionLine,
                        replyToMessageId: event.message_id ?? event.msg_id ?? null,
                    });
                }
                else {
                    throw new Error('当前通道未挂载视频发送器');
                }
            }
            catch (err) {
                if (ticket.recalled)
                    return true;
                const errReply = `⚠️ 视频提取失败：${truncateText(String(err instanceof Error ? err.message : err), 120)}`;
                await reply.send(errReply);
                return true;
            }
            // Delivery already succeeded. A local write failure must never trigger another reply.
            reply.commit(`[已提取并发送${extracted.platform}视频] ${captionLine}`);
            appendActivity(`${key} [video_extract] ${sender} 0-Token 提取 ${extracted.platform} 视频`);
            if (!ticket.recalled)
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
        if (idiomTrigger.triggered) {
            if (!idiomTrigger.word && idiomTrigger.mode === 'slash') {
                const reply = prepareDirectReply(key, st);
                const helpText = formatIdiomHelpText(idiomCfg);
                await reply.send(helpText);
                return true;
            }
            if (idiomTrigger.word) {
                if (!idiomTrigger.useLlm) {
                    const entry = await resolveIdiomEntry(idiomTrigger.word, {
                        enableOnline: idiomCfg.enableOnlineLookup !== false,
                    });
                    const reply = prepareDirectReply(key, st);
                    const replyText = entry
                        ? formatLocalIdiomReply(entry, {
                            showDerivation: idiomCfg.showDerivation,
                            prefix: idiomCfg.replyPrefix,
                        })
                        : formatIdiomNotFoundReply(idiomTrigger.word, { prefix: idiomCfg.replyPrefix });
                    const idiomForwardMode = idiomCfg.packAsForward ? 'force' : 'never';
                    if (await reply.send(replyText, idiomForwardMode)) {
                        idiomHistoryStore?.addRecord({
                            word: idiomTrigger.word,
                            sessionKey: key,
                            userId: event.user_id,
                            sender,
                            mode: 'local',
                            triggerMode: idiomTrigger.mode,
                            source: entry?.source || 'not_found',
                            preview: replyText.slice(0, 260),
                        });
                        appendActivity(`${key} [idiom_analyze] 0-Token 秒回「${idiomTrigger.word}」（${entry?.source || 'not_found'}）`);
                    }
                    return true;
                }
                // 大模型分支仅需本地拼音/释义/出处参考，跳过 zdic 在线抓取避免白等 2.3s
                const entry = lookupIdiomLocal(idiomTrigger.word);
                const directive = buildIdiomLlmDirective({
                    word: idiomTrigger.word,
                    entry,
                    config: idiomCfg,
                    sender,
                });
                pendingIdiomByKey?.set(key, {
                    word: idiomTrigger.word,
                    entry,
                    directive,
                    mode: idiomTrigger.mode,
                    sender,
                    at: Date.now(),
                });
                idiomHistoryStore?.addRecord({
                    word: idiomTrigger.word,
                    sessionKey: key,
                    userId: event.user_id,
                    sender,
                    mode: 'llm',
                    triggerMode: idiomTrigger.mode,
                    source: entry?.source || 'web_search',
                    preview: `已直唤大模型润色（参考来源：${entry?.source || '待联网核实'}）`,
                });
                st.bootstrapSent = true;
                saveSocialV2State({ key });
                scheduleWakeV2(key, 'idiom_analyze');
                appendActivity(`${key} [idiom_analyze] 触发大模型成语解析「${idiomTrigger.word}」（${idiomTrigger.mode}）`);
                return true;
            }
        }
    }
    return false;
}
