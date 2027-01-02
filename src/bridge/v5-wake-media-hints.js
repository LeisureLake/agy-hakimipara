import { pendingDrawingHint, rememberDrawingReferences } from './background-drawing.js';
import { usesBackgroundDrawing } from '../v5/ref-image-settings.js';
import fs from 'node:fs';
import { resolveCodexBinary } from '../codex-imagegen.js';
import { buildTurnTtsPromptAndAutoVoicePlan } from '../group-enhancements.js';
import { buildSuspectedMemeTurnHint, hasConfirmedLocalSlangMatch } from '../meme-suspect.js';
import { resolveTurnComposerOwnerContext } from '../v5/turn-rollover.js';
import { sniffWakePromptIntents } from '../v5/wake-intents.js';
import { buildStickerContext, buildStickerStrategyHint, evaluateStickerTurnGate, stickerLearningGate } from '../sticker-lib.js';
import { evaluateKaomojiTurnGate, buildKaomojiPromptLine } from '../kaomoji-lib.js';
import { buildQqFacePromptHint, isQqFaceEnabled, normalizeQqFaceConfig } from '../qq-faces.js';
import { managedStudio } from '../v5/studio-fallback.js';
import { buildRefImagePromptHint } from '../ref-image-lib.js';
import { isGroupSessionKey, isPrivateSessionKey } from '../platform-key.js';
function captureMediaSources(deps, checkOwnerChat, studioSupport) {
    const { cfg, refImageStore, agyDailySchedule, stickerVectorIndex = null, extensionManager, botPermissions = null, autoVoiceRng = Math.random, getStickerEntries, getSelfNickCandidates, confirmedSlangListV2, resolveSessionRole, getVisibleStickerEntries, v2ToolEnabled, resolveSelfAvatarPath = null, } = deps;
    return {
        cfg,
        refImageStore,
        agyDailySchedule,
        stickerVectorIndex,
        extensionManager,
        botPermissions,
        autoVoiceRng,
        getStickerEntries,
        getSelfNickCandidates,
        confirmedSlangListV2,
        resolveSessionRole,
        getVisibleStickerEntries,
        v2ToolEnabled,
        resolveSelfAvatarPath,
        checkOwnerChat,
        studioSupport,
    };
}
function inspectWakeMedia({ cfg, getStickerEntries, refImageStore, getSelfNickCandidates, checkOwnerChat, confirmedSlangListV2 }, { st, activeRole, key, scopedSt, reason, contextQuery, onDemandActive, providerActive, hasNativeSearchWeb }) {
    const stickerCfg = cfg.socialV2?.sticker ?? {};
    const stickerGate = stickerCfg.enabled !== false ? evaluateStickerTurnGate(st, stickerCfg.sendProbability, { forceNew: true }) : { allowed: false, probability: 0 };
    const liveStickers = typeof getStickerEntries === 'function' ? getStickerEntries() : [];
    const studioCfg = refImageStore.getStudioConfig({ maskSecret: false });
    const selfNameCandidates = [activeRole, ...(typeof getSelfNickCandidates === 'function' ? getSelfNickCandidates(key) || [] : [])]
        .map((s) => String(s || '').trim())
        .filter((s) => s.length >= 2);
    const isPrivWakeNow = isPrivateSessionKey(key);
    const intentSniff = sniffWakePromptIntents({
        unreadMessages: st.unread,
        recentMessages: scopedSt.recentMessages,
        wakeReason: reason,
        contextQuery,
        selfNames: selfNameCandidates,
        isPrivate: isPrivWakeNow,
        isOwner: Boolean(checkOwnerChat(key)),
        directedWake: isPrivWakeNow || /^(?:atMention|nameMention|quote|bootstrap|direct)/i.test(String(reason || '')),
        lazyEnabled: onDemandActive || cfg.socialV2?.fastPath?.lazyToolGuides !== false,
    });
    const localMemeHit = Boolean(intentSniff.needsMemeCheck &&
        typeof confirmedSlangListV2 === 'function' &&
        hasConfirmedLocalSlangMatch(confirmedSlangListV2(key, { query: '', limit: 200 }), intentSniff.suspectedMeme?.plan || intentSniff.suspectedMeme?.candidate));
    const suspectedMemeLine = !providerActive && intentSniff.needsMemeCheck
        ? buildSuspectedMemeTurnHint(intentSniff.suspectedMeme, {
            hasNativeSearchWeb,
            hasLocalHit: localMemeHit,
        })
        : '';
    return { stickerCfg, stickerGate, intentSniff, liveStickers, studioCfg, selfNameCandidates, suspectedMemeLine };
}
function buildStickerLines({ getVisibleStickerEntries, stickerVectorIndex, cfg }, { thinShellActive, useDiet, onDemandActive, reason, key, contextQuery, specBundle, st }, { stickerCfg, stickerGate, intentSniff, liveStickers }) {
    function renderStickerText() {
        if (stickerCfg.enabled === false)
            return '';
        if (!stickerGate.allowed)
            return thinShellActive
                ? ''
                : useDiet || onDemandActive
                    ? '【表情包】本轮纯文字，勿传 sticker。\n\n'
                    : `【表情包频控】本轮已按控制台表情包概率设置（${Math.round(stickerGate.probability * 100)}%）设为纯文字回合，请勿调用 qq_send_sticker 或在 qq_send_message 中传 stickerId。\n\n`;
        if (stickerCfg.includeInPrompt === false)
            return '';
        const shareCollectedAcrossGroups = stickerCfg.collect?.shareAcrossGroups === true;
        const compact = onDemandActive && !intentSniff.needsStickerOp && reason !== 'bootstrap';
        const compactMax = compact ? Math.min(4, Math.max(2, Number(stickerCfg.promptMaxStickers ?? 8))) : null;
        const ctxText = !compact && specBundle && typeof specBundle.stickerCtxText === 'string'
            ? specBundle.stickerCtxText
            : buildStickerContext(getVisibleStickerEntries(liveStickers, key), compactMax ?? stickerCfg.promptMaxStickers ?? 8, key, {
                contextQuery,
                includeBuiltin: stickerCfg.includeBuiltinStickers !== false,
                disabledPacks: stickerCfg.disabledPacks ?? [],
                shareCollectedAcrossGroups,
                vectorScores: stickerVectorIndex?.getStickerVectorScoresSync?.(contextQuery) || null,
            });
        if (useDiet || onDemandActive)
            return ctxText ? `${ctxText}\n\n` : '';
        return `${buildStickerStrategyHint(stickerGate.probability)}\n${ctxText}\n\n`;
    }
    const stickerLine = renderStickerText();
    const kaomojiGate = evaluateKaomojiTurnGate(st, cfg.socialV2?.kaomoji, { forceNew: true });
    const kaomojiLine = thinShellActive
        ? kaomojiGate.enabled && kaomojiGate.allowed
            ? '【颜文字】需要时最多点缀 1 个 {{k:情绪词}}。\n\n'
            : ''
        : useDiet || onDemandActive
            ? !kaomojiGate.enabled
                ? ''
                : kaomojiGate.allowed
                    ? '【颜文字】本轮最多点缀 1 个 {{k:情绪词}}。\n\n'
                    : '【颜文字】本轮纯文字。\n\n'
            : `${buildKaomojiPromptLine(kaomojiGate)}\n\n`;
    const qqFaceCfg = normalizeQqFaceConfig(cfg.socialV2?.qqFace);
    const qqFaceLine = !isQqFaceEnabled(cfg, key)
        ? ''
        : thinShellActive
            ? `【QQ小表情】可穿插 [表情:名称]（单条≤${qqFaceCfg.maxPerBubble}个，如 doge/捂脸/笑哭/比心）。\n\n`
            : useDiet || onDemandActive
                ? ''
                : `${buildQqFacePromptHint(qqFaceCfg.maxPerBubble)}\n\n`;
    return { stickerLine, kaomojiLine, qqFaceLine };
}
function managedProviders(config, support) {
    if (managedStudio(config))
        return { isAgyNativeStudio: false, available: true };
    const current = support(config);
    return { ...current, available: current.hasOpenAiStudio || current.hasComfyUiStudio };
}
function allowContextualImage({ v2ToolEnabled }, { key, reason, triggerUserId, providerActive }, { intentSniff, studioCfg }) {
    // Keep unrelated tools folded and never expand a random group wake.
    const directed = isPrivateSessionKey(key) || /^(?:atMention|nameMention|quote|direct)\b/i.test(reason);
    return directed && !!triggerUserId && !providerActive && studioCfg.proactiveStrategy === 'contextual' &&
        !intentSniff.needsImageGen && !intentSniff.needsImageDelivery &&
        (v2ToolEnabled('sendGeneratedImage') || v2ToolEnabled('codexGenerateImage'));
}
function preflightImage(sources, media, hints) {
    const { key, triggerUserId = '' } = media;
    const { intentSniff } = hints;
    const guard = sources.refImageStore.imagegenGuard;
    const actor = { sessionKey: key, isOwner: sources.checkOwnerChat(key) };
    const whitelisted = guard?.isSessionWhitelisted?.(actor)?.allowed !== false;
    const soft = allowContextualImage(sources, media, hints);
    const requested = soft || intentSniff.needsImageGen || intentSniff.needsImageDelivery;
    const ids = intentSniff.needsImageDelivery && !intentSniff.needsImageGen
        ? intentSniff.imageDeliveryUserIds : intentSniff.imageGenUserIds;
    const actors = new Set(ids);
    if (triggerUserId || !actors.size)
        actors.add(triggerUserId);
    const allowed = whitelisted && (!requested || [...actors].every(callerUserId => guard?.check?.({ ...actor, callerUserId })?.allowed !== false));
    if (!allowed) {
        intentSniff.needsImageGen = false;
        intentSniff.needsImageDelivery = false;
    }
    else if (soft) {
        intentSniff.needsImageGen = true;
        intentSniff.imageGenUserIds = [triggerUserId];
    }
    return { allowed, softImageGen: allowed && soft, blocked: requested && !allowed };
}
function buildImagePlan({ studioSupport, v2ToolEnabled }, { onDemandActive, reason, key }, { intentSniff, studioCfg }, { allowed: imagegenAllowedForSession, softImageGen, blocked }) {
    const active = imagegenAllowedForSession && (!onDemandActive || reason !== 'bootstrap');
    const effectiveNeedsImageGen = Boolean(active && !softImageGen && intentSniff.needsImageGen);
    const effectiveDeliveryOnly = Boolean(active && !intentSniff.needsImageGen && intentSniff.needsImageDelivery);
    const { isAgyNativeStudio, available } = managedProviders(studioCfg, studioSupport);
    const background = usesBackgroundDrawing(studioCfg, key) && v2ToolEnabled('codexGenerateImage') && v2ToolEnabled('sendGeneratedImage');
    const hasCodexOrApi = effectiveNeedsImageGen &&
        v2ToolEnabled('codexGenerateImage') &&
        (background || available || (!(isAgyNativeStudio && v2ToolEnabled('sendGeneratedImage')) && Boolean(resolveCodexBinary())));
    const proactiveImageHint = studioCfg.proactiveStrategy === 'contextual' ? '；当聊到穿搭、自拍或适合配图的场景时，可主动调画图或自拍工具分享一张图（保持克制，不刷屏）' : '';
    if (background && (hasCodexOrApi || softImageGen)) {
        const opening = key.startsWith('qq:group:') ? '群聊用 startMessage 自然说一句开画了，桥接代发。' : '';
        const intent = softImageGen ? '仅在确有制图需求时' : '';
        const imageGenLine = `【后台画图】${intent}只调用工作室工具 qq_codex_generate_image，勿在本轮自行画图。传 prompt、原请求 replyToMessageId，改图传 referenceMessageIds，随图配文用 caption。${opening}queued=true 表示已接单，立即 <cat-silent/> 收尾，不再另发等待提示、不重画、不报喜。完成后自动发回原会话，失败会再通知你${proactiveImageHint}。\n\n`;
        return { effectiveNeedsImageGen, imagegenAllowedForSession, hasCodexOrApi: true, imageGenLine, background };
    }
    const imageGenLine = blocked
        ? '【生图限制】本轮未通过授权或额度检查，禁止调用 generate_image、image-generator 或其他生图与投递工具。\n\n'
        : softImageGen
            ? '【按需制图】仅在上下文确有制图或重画需求时生成并投递，普通问答只回复文字。\n\n'
            : effectiveDeliveryOnly
                ? v2ToolEnabled('sendGeneratedImage')
                    ? '【成图补发】本轮仅放行投递当前会话中与原请求者绑定且仍在有效期内的近期成图（qq_send_generated_image）；若无匹配成图任务或被拦截，请明确告知需先说明想画的内容，勿触发新生图。\n\n'
                    : ''
                : !effectiveNeedsImageGen
                    ? ''
                    : isAgyNativeStudio && v2ToolEnabled('sendGeneratedImage')
                        ? `【AI 画图与改图（AGY 原生生图）】当有人让你画图、发自拍或参考图片二创时：若当前环境提供同步 \`generate_image\` 工具请优先同步生图（命中下方本地参考图时**必须**在 \`ImagePaths: [...]\` 参数中传入对应本地路径；画自己时外貌严格以「⭐本人」参考图为准，勿照抄冲突的角色卡外貌文字）；若使用 \`invoke_subagent(TypeName="image-generator")\` 异步生图，可先调 \`qq_send_message\` 回一句简短等待（如“稍等我画一下～”），若需要先自检，可调用 qq_send_generated_image 并传 previewOnly=true，仅预览、不发送。**确认成图后必须调用 \`qq_send_generated_image(key, imagePath, token, caption?, replyToMessageId?)\` 把图实际发到 QQ（如需随图配文请传 caption 或另调 qq_send_message，不要只写在最终正文里），绝对不能只口头回复“画好了”而不发图！**${proactiveImageHint}。\n\n`
                        : hasCodexOrApi
                            ? `【AI 画图与改图】当有人让你用画图/生图，或参考群内某张图改图/二创时，直接调用 qq_codex_generate_image(key, prompt, token, caption?, referenceMessageIds?, shape?, replyToMessageId?) 即可生成并发出（宿主会自动挂载生图工作室参考图，无需再调 qq_send_generated_image；如需随图配文请传 caption 或另调 qq_send_message，不要只写在最终正文里）${proactiveImageHint}；若用 image-generator 子代理画图，收到成图路径后必须紧接着调用 \`qq_send_generated_image\` 发出，绝对不能只说“画好了”而不发图。\n\n`
                            : v2ToolEnabled('sendGeneratedImage')
                                ? `【AI 画图与改图】需要画图或生成图片时，若用同步 \`generate_image\` 或异步 \`image-generator\` 子代理画完后，收到成图路径必须立即调用 \`qq_send_generated_image(key, imagePath, token)\` 实际发到 QQ，绝对不能只说“画好了”而不发图${proactiveImageHint}。\n\n`
                                : '';
    return { effectiveNeedsImageGen, imagegenAllowedForSession, hasCodexOrApi, imageGenLine };
}
function buildImageReferences({ v2ToolEnabled, agyDailySchedule, refImageStore, resolveSelfAvatarPath }, { providerActive, contextQuery }, { selfNameCandidates, studioCfg }, { effectiveNeedsImageGen, background }) {
    const refsAllowed = !providerActive && effectiveNeedsImageGen && (v2ToolEnabled('sendGeneratedImage') || v2ToolEnabled('codexGenerateImage'));
    if (!refsAllowed)
        return { turnRefs: [], refImageLine: '' };
    const lowerQuery = String(contextQuery || '').toLowerCase();
    const hitsDynamicSelfName = selfNameCandidates.some((n) => lowerQuery.includes(n.toLowerCase()));
    const wantSelfRef = hitsDynamicSelfName ||
        /画(?:一?[张幅个下点]*(?:你自己|自己|你|本人|自画像|头像)|你|自己|本人|自画像)|(?:把|给)(?:你自己|自己|你|本人)画|你(?:自己|本人|的)?(?:自拍|照片|写真|穿搭|衣服|样子|形象|立绘|头像)|自拍|自设|本人|自画像|看看你|(?:拍|发|来|整)一?[张幅个](?:照|照片|自拍|写真)|穿搭|衣服|此刻|现在|在哪|日常|cat|猫猫|哈基米|基米/i.test(contextQuery);
    const needScheduleRef = wantSelfRef || /照片|画|生图/i.test(contextQuery);
    const linkText = needScheduleRef ? String(agyDailySchedule.getActiveStudioLinkText() || '') : '';
    const matchQuery = [contextQuery, linkText].filter(Boolean).join('\n');
    let matchedRefs = refImageStore.matchByText(matchQuery, { maxCount: 3 });
    if (wantSelfRef && studioCfg.autoSelfRefInImages !== false) {
        const uploadedSelf = typeof refImageStore.getSelfEntry === 'function' ? refImageStore.getSelfEntry() : null;
        if (uploadedSelf?.filePath) {
            const existing = matchedRefs.find((r) => r && (r.id === uploadedSelf.id || r.filePath === uploadedSelf.filePath));
            const pinnedSelf = {
                ...uploadedSelf,
                isSelf: true,
                matchedTags: existing?.matchedTags?.length ? existing.matchedTags : ['⭐本人主设'],
            };
            const rest = matchedRefs.filter((r) => r && r.id !== uploadedSelf.id && r.filePath !== uploadedSelf.filePath);
            matchedRefs = [pinnedSelf, ...rest].slice(0, 3);
        }
        else if (!matchedRefs.some((r) => r?.isSelf) && typeof resolveSelfAvatarPath === 'function') {
            const fallbackAvatar = String(resolveSelfAvatarPath() || '').trim();
            if (fallbackAvatar && fs.existsSync(fallbackAvatar)) {
                const pinnedDefault = {
                    id: '__builtin_self_avatar__',
                    name: '默认猫猫本人主设',
                    category: 'character',
                    isSelf: true,
                    filePath: fallbackAvatar,
                    matchedTags: ['⭐本人默认主设'],
                    note: '未上传自定义主设图时默认沿用内置形象，人物外貌特征请严格以此图为准',
                };
                matchedRefs = [pinnedDefault, ...matchedRefs].slice(0, 3);
            }
        }
    }
    // The host attaches references. Avoid instructing the chat engine to start a second, foreground render.
    const turnRefs = background ? matchedRefs.map(item => ({ ...item, filePath: '' })) : matchedRefs;
    const hint = buildRefImagePromptHint(turnRefs, { provider: studioCfg.provider, background });
    const refImageLine = hint ? `${hint}\n\n` : '';
    return { turnRefs, refImageLine };
}
function allowStickerLearning({ cfg, extensionManager, v2ToolEnabled }, key) {
    const sticker = cfg.socialV2?.sticker;
    if (sticker?.enabled === false || sticker?.collect?.enabled === false || !v2ToolEnabled('collectSticker'))
        return false;
    return typeof stickerLearningGate(extensionManager, isGroupSessionKey(key)) === 'function';
}
function buildDeliveryHints({ cfg, v2ToolEnabled, resolveSessionRole, botPermissions, autoVoiceRng, checkOwnerChat, extensionManager }, { st, key, reason }, { intentSniff }) {
    const canStealSticker = allowStickerLearning({ cfg, extensionManager, v2ToolEnabled }, key);
    const unreadImgIds = canStealSticker
        ? [
            ...new Set((Array.isArray(st.unread) ? st.unread : [])
                .filter((m) => m &&
                !m.isSelf &&
                m.messageId &&
                ((Array.isArray(m.media) && m.media.some((x) => x?.kind === 'image')) ||
                    /\[(?:图片|动画表情|表情)\]/.test(String(m.text || m.plain || ''))))
                .map((m) => String(m.messageId))),
        ].slice(-2)
        : [];
    const allowStealHint = !(isPrivateSessionKey(key) && cfg.socialV2?.sticker?.privateStealHint === false);
    const collectStickerHintLine = allowStealHint && unreadImgIds.length > 0
        ? `【偷图小提醒】本轮群友发了图片/表情（messageId=${unreadImgIds.join(', ')}）：用 qq_get_message_images 看完后，如果觉得搞笑、魔性或有梗，非常鼓励顺手调一次 qq_collect_sticker(key, messageId, token, remark, tags) 偷进本群表情库，以后聊天直接拿群友的图用 qq_send_sticker 反杀/玩梗会超像活人（挑真正好玩的偷，普通截图/二维码/广告不偷，单轮最多偷 1 张）。\n\n`
        : '';
    const ttsSpontaneous = Boolean(!String(key || '')
        .toLowerCase()
        .startsWith('wechat:') &&
        cfg.socialV2?.voice?.tts?.enabled === true &&
        v2ToolEnabled('sendVoice') &&
        cfg.socialV2?.voice?.tts?.spontaneousSpeak === true);
    const ttsLine = buildTurnTtsPromptAndAutoVoicePlan({
        key,
        st,
        cfg,
        reason,
        intentSniff,
        fastTagEnabled: cfg.socialV2?.fastPath?.enabled !== false,
        preSleepEnabled: cfg.socialV2?.wake?.preSleepWaitEnabled === true && !isPrivateSessionKey(key),
        v2ToolEnabled,
        resolveSessionRole,
        botPermissions,
        autoVoiceRng,
    });
    const reminderLine = intentSniff.needsReminder && v2ToolEnabled('reminders')
        ? '【持久化闹钟/定时提醒】当对方让你「每天/工作日/某天几点叫起床或提醒某事」时，调用 `qq_reminder_add(key, token, scheduleType="daily|weekdays|once", time="HH:MM", message)`（配套 `qq_reminder_list` / `qq_reminder_remove`），写入跨会话持久化闹钟（重启、换窗均不丢失）。\n\n'
        : '';
    st.lastWakeOwnerCtx = resolveTurnComposerOwnerContext({
        st,
        cfg,
        key,
        isOwnerSession: checkOwnerChat(key),
    });
    const composerReady = Boolean(intentSniff.needsCompose &&
        v2ToolEnabled('composeMusic') &&
        extensionManager?.list?.()?.some((e) => e?.id === 'fluidsynth-composer' && e.enabled !== false && !e.loadFailed));
    const composerLine = composerReady
        ? `【AI 编曲工坊】当对方要求作曲、编曲或弹一首曲子时，直接调用受控工具 \`qq_compose_music(key="${key}", token="${st.agentToken}", score={title, tempo, timeSignature:[4,4], tracks:[{instrument:"acoustic_grand_piano", volume:95, notes:[["E4",0,1,88]]}]}, replyText="简短自然回复", throughSeq)\` 提交结构化乐谱并后台渲染发曲（切勿把大段 JSON 乐谱直接发进聊天框）。\n\n`
        : '';
    return { unreadImgIds, collectStickerHintLine, ttsSpontaneous, ttsLine, reminderLine, composerLine };
}
export function createWakeMediaHints(deps, checkOwnerChat, studioSupport) {
    const sources = captureMediaSources(deps, checkOwnerChat, studioSupport);
    return function buildWakeMediaHints({ triggerUserId = '', key, reason, st, providerActive, scopedSt, activeRole, useDiet, onDemandActive, thinShellActive, contextQuery, specBundle, hasNativeSearchWeb, }) {
        const media = {
            triggerUserId,
            key,
            reason,
            st,
            providerActive,
            scopedSt,
            activeRole,
            useDiet,
            onDemandActive,
            thinShellActive,
            contextQuery,
            specBundle,
            hasNativeSearchWeb,
        };
        const hints = inspectWakeMedia(sources, media);
        const { stickerGate, selfNameCandidates, intentSniff, suspectedMemeLine } = hints;
        const { stickerLine, kaomojiLine, qqFaceLine } = buildStickerLines(sources, media, hints);
        const gate = preflightImage(sources, media, hints);
        const plan = buildImagePlan(sources, media, hints, gate);
        const { imagegenAllowedForSession, hasCodexOrApi, imageGenLine } = plan;
        const { turnRefs, refImageLine } = buildImageReferences(sources, media, hints, plan);
        rememberDrawingReferences(media.st, plan.background ? turnRefs : null);
        const { unreadImgIds, collectStickerHintLine, ttsSpontaneous, ttsLine, reminderLine, composerLine } = buildDeliveryHints(sources, media, hints);
        return {
            stickerGate,
            selfNameCandidates,
            intentSniff: { ...intentSniff, softImageGen: gate.softImageGen },
            suspectedMemeLine,
            stickerLine,
            kaomojiLine,
            qqFaceLine,
            imagegenAllowedForSession,
            hasCodexOrApi,
            imageGenLine: (providerActive ? '' : pendingDrawingHint(st)) + imageGenLine,
            turnRefs,
            refImageLine,
            unreadImgIds,
            collectStickerHintLine,
            ttsSpontaneous,
            ttsLine,
            reminderLine,
            composerLine,
        };
    };
}
