import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createWakeInbox, recordWakeMessage } from './v5-wake-inbox.js';
import { createWakeDelivery, wakeDeliveryPorts } from '../v5/wake-delivery.js';
import { isExternalChatBackendMode } from '../external-chat-backend.js';
import { truncateText } from '../md-to-plain.js';
import { buildOwnerProactiveToolGuide, containsGoodnightKeyword } from '../owner-proactive.js';
import { parsePlatformKey, isGroupSessionKey, isPrivateSessionKey } from '../platform-key.js';
import { buildLocalVideoTurnPromptLine, hasExplicitBiliDigestIntent, hasExplicitBiliWatchIntent } from '../v5/wake-intents.js';
import { filterExtensionExtraPromptOnDemand } from '../prompt-profile.js';
import { describeAge, sanitizeUntrustedText } from '../qq-model-view.js';
import { detectModelRefusalOutput } from '../v5/reply-output-guard.js';
import { findBiliMemberBindingByGroupUser } from '../bili-client.js';
import { isDirectedWakeReason } from './wake-scheduler-runtime.js';
import { resolveWakePorts, createWakeServices, initWakeRuntime, wakeApi } from './v5-wake-services.js';
import {
  createWakeRequest,
  resolveReplyPolicy,
  composeSleepGuidance,
  resolveWakeIdentity,
  collectWakeHistory,
  selectWakeMemories,
  describeWakeStatus,
} from './v5-wake-context.js';
import { wakeTone, renderWakeReason, applyChatStyle, finalizeWakePrompt } from './v5-wake-reason.js';
export function createWakePromptAndScheduler(deps) {
  // Keep the internal async preparation port out of the public scheduler API.
  const { prepareWakePromptV2: _prepare, ...api } = assembleWakePromptAndScheduler(
    {
      wakeServices: deps,
      wakeTurnState: deps,
      wakeIdentity: deps,
      wakeIntake: deps,
      promptFormatting: deps,
      wakeDispatch: deps,
    },
    true,
  );
  return api;
}
export function assembleWakePromptAndScheduler(parts, legacyGroupContext = false) {
  const ports = resolveWakePorts(parts);
  const { cfg, isCliProcessIdentityBound } = ports;
  let schedulerRuntime;
  const runtime = () => schedulerRuntime;
  const services = createWakeServices(parts, ports, buildV2TargetTokenHeader, buildCarryoverDigestV2, runtime, (studioCfg) => {
    const isAgyNativeStudio = studioCfg.provider === 'agy-native';
    const hasOpenAiStudio = studioCfg.provider === 'openai-compat' && Boolean(studioCfg.apiKey);
    const hasComfyUiStudio = studioCfg.provider === 'comfyui' && Boolean(studioCfg.comfyuiBaseUrl);
    return { isAgyNativeStudio, hasOpenAiStudio, hasComfyUiStudio };
  });
  const prepareIncoming = createWakeInbox(services);
  function appendSocialV2Message(...args) {
    const incoming = prepareIncoming(...args);
    if (!incoming) return;
    const interactionText = incoming.plainContent || incoming.textContent;
    return recordWakeMessage(services, runtime, recordPassive, interactionText, incoming);
  }
  // Only this inbox consumes the asynchronous write barrier. Legacy receivers expect null metadata.
  appendSocialV2Message.supportsMemoryBarrier = true;
  function recordPassive(key, plainContent, textContent, nowMs) {
    const { companionState } = services;
    try {
      companionState?.recordChatInteraction?.({
        scope: key,
        userText: plainContent || textContent,
        consumeEnergy: false,
        nowMs,
      });
    } catch (cause) {
      fallbackChannel.publish('bridge.wake-prompt-and-scheduler:fallback:appendSocialV2Message.recordChatInteraction', cause);
    }
  }
  const started = startWakeRuntime(parts, services, runtime);
  schedulerRuntime = started.schedulerRuntime;
  const prepareWakePromptV2 = createWakePreparer(services, buildWakePromptV2);
  const api = wakeApi(services, started, buildWakePromptV2, appendSocialV2Message, createPokeHandler(services));
  return { ...api, prepareWakePromptV2 };
  function buildV2TargetTokenHeader(key, agentToken) {
    const option = arguments[2];
    const opts = option && typeof option === 'object' && 'readOnlyFastTurn' in option ? option : { readOnlyFastTurn: false };
    if (isCliProcessIdentityBound()) {
      return `【目标会话】${key}\n（会话身份令牌已由 CLI 进程环境变量安全绑定；调用工具时 key 请填 "${key}"，无需在文本中输出 token）\n\n`;
    }
    if (opts.readOnlyFastTurn) {
      return `【目标会话】${key}（本轮为免写工具极速直出回合，请直接用 <cat-reply> / <cat-silent/> / <lookup/> 单轮响应，切勿调用发送写工具；仅在调用只读辅助工具时传 key="${key}"、token="${agentToken}"）\n\n`;
    }
    return `【目标会话】${key}\n【会话令牌】${agentToken}（调用二代状态/发送工具如 qq_send_message、qq_reply、qq_get_prompt、qq_get_recent_messages、qq_mark_read 等时，参数 key 请填 "${key}"，token 填此令牌；qq_status 为无参工具，不要传 token 或 key）\n\n`;
  }
  function buildCarryoverDigestV2(st, maxMessages = 14, snapshotRecent = []) {
    const sections = [];
    const compressed = String(st?.carryoverSummary || '').trim();
    if (compressed) {
      sections.push(`【上一段长会话自动压缩摘要（供无损衔接长对话）】\n${truncateText(compressed, 700)}`);
    }
    const count = Math.min(40, Math.max(0, Number(maxMessages) || 0));
    if (count > 0 && st && Array.isArray(st.recentMessages) && st.recentMessages.length) {
      const unreadSeqs = new Set((Array.isArray(st.unread) ? st.unread : []).map((u) => u?.seq).filter(Boolean));
      const readHistory = st.recentMessages.filter((m) => m && !unreadSeqs.has(m.seq));
      const slice = readHistory.slice(-count);
      const included = new Map((snapshotRecent || []).filter((m) => Number.isSafeInteger(m?.seq)).map((m) => [m.seq, m]));
      const lines = [],
        selfToneSamples = [];
      const ownerTag = (typeof cfg !== 'undefined' ? String(cfg?.ownerTitle || '').trim() : '') || '管理员';
      for (const m of slice) {
        const rawBody = String(m.plain || m.text || '');
        if (m.isSelf && typeof detectModelRefusalOutput === 'function' && detectModelRefusalOutput(rawBody)) continue;
        const cleanBody = sanitizeUntrustedText(rawBody);
        const who = m.isSelf ? '【你】' : `${m.isOwner ? `[${ownerTag}]` : ''}${sanitizeUntrustedText(m.sender || '群友')}`;
        const body = truncateText(cleanBody, 140);
        if (m.isSelf && body) selfToneSamples.push(truncateText(body, 90));
        const shown = included.get(m.seq);
        if (
          shown &&
          String(shown.messageId ?? '') === String(m.messageId ?? '') &&
          Boolean(shown.isSelf) === Boolean(m.isSelf) &&
          Boolean(shown.isOwner) === Boolean(m.isOwner) &&
          shown.sender === sanitizeUntrustedText(m.sender || '群友') &&
          (shown.plain || shown.text || '') === cleanBody
        )
          continue;
        if (body) lines.push(`- ${who}：${body}`);
      }
      if (lines.length)
        sections.push(
          `【前情对话接力（上一段超长上下文已自动归档瘦身，以下是最近 ${lines.length} 条已读对话供承接语境）】\n${truncateText(lines.join('\n'), 2200)}`,
        );
      if (selfToneSamples.length)
        sections.push(
          `【语气与熟络度延续锚点】以下原话仅用于承接话题与熟络氛围，无需重新寒暄。称呼、敬语与口吻以当前角色卡为准，不要模仿偶发偏差。\n${selfToneSamples
            .slice(-5)
            .map((t) => `- 「${t}」`)
            .join('\n')}`,
        );
    }
    return sections.length ? `${sections.join('\n\n')}\n\n` : '';
  }
  function buildWakePromptV2(key, reason, options = {}, prepared) {
    // Only this request is enriched in place. Keep caller-owned options and the scheduler separate.
    const request = createWakeRequest(key, reason, options);
    request.triggerSeq ||= services.wakeReasonSeq(reason);
    const wakeIdentity = resolveWakeIdentity(services, request);
    const wakeHistory = collectWakeHistory(services, wakeIdentity, legacyGroupContext);
    const wakeMemories = selectWakeMemories(services, wakeHistory);
    // A role switch while recall is pending invalidates the prepared snapshot.
    const render = prepared?.role === wakeMemories.activeRole ? prepared?.render : undefined;
    const wakeHints = composeWakeHints(services, wakeMemories, render);
    const mediaHints = composeMediaHints(services, wakeHints);
    const replyPolicy = resolveReplyPolicy(services, mediaHints);
    const sleepGuidance = composeSleepGuidance(replyPolicy);
    const wakeStatus = describeWakeStatus(services, sleepGuidance);
    const wakeProtocol = composeWakeProtocol(services, wakeStatus);
    const wakeContext = assembleWakeContext(services, wakeProtocol);
    const wakeReason = renderWakeReason(services, wakeContext);
    const chatStyle = applyChatStyle(services, wakeReason);
    return finalizeWakePrompt(services, chatStyle);
  }
}
function createWakePreparer(services, buildWakePromptV2) {
  return prepareWakePromptV2;
  async function prepareWakePromptV2(key, providerActive) {
    const manager = services.lorebookManager;
    if (providerActive || !manager?.preparePromptInjection) return buildWakePromptV2;
    const role = services.resolveSessionRole(key);
    const render = await manager.preparePromptInjection(role);
    return (target, reason, options = {}) => buildWakePromptV2(target, reason, options, target === key ? { role, render } : undefined);
  }
}
function affectionGuidance(style, fast) {
  const header =
    style === false
      ? '【好感度记录(-20~100)】'
      : fast
        ? '【好感度姿态(-20~100)】按画像关系分展现亲疏态度；'
        : '【三维六级好感度(-20~100)】关系分 不喜/正常/熟悉/亲近/亲密/思慕 六级（并含信任度与亲密度），请按画像中当前关系姿态展现对应亲疏态度；';
  if (fast)
    return `${header}若本轮对方明显暖心投缘(+1~+5)或无礼冒犯(-2~-8)，直接在 \`<cat-reply affection="+2" target="对方昵称或QQ号" reason="简短原因">\` 属性中附带（平淡日常无需填）。\n\n`;
  return `${header}若本轮对方明显暖心投缘(+1~+5)、护短守信/靠谱交心（可同时传 affectionTrustDelta +0.5~+3）、熟人善意玩梗斗嘴(0~-1且设 affectionFriendlyBanter=true)或无礼冒犯/失信(-2~-8)，可在 qq_send_message 顺带传 affectionDelta、affectionReason，且群聊务必传 affectionTarget="对方昵称或QQ号" 锁定目标防止加错人（不回文字直接潜水扣分可调 qq_adjust_affection 并传 target；普通平淡日常无需传）。\n\n`;
}
function composeWakeHints(services, turn, render) {
  const { lorebookManager, checkOwnerChat, cfg, resolveSessionPromptHintsV2, formatParticipationV2, buildWakeMediaHints } = services;
  const {
    providerActive,
    specBundle,
    activeRole,
    st,
    contextQuery,
    recentHumanLines,
    key,
    lastIncomingMsg,
    scopedSt,
    thinShellActive,
    reason,
    useDiet,
    onDemandActive,
  } = turn;
  const loreText =
    !providerActive && lorebookManager
      ? specBundle && typeof specBundle.loreText === 'string'
        ? specBundle.loreText
        : (render ?? lorebookManager.buildPromptInjection.bind(lorebookManager))({
            roleName: activeRole,
            sessionState: st,
            query: contextQuery,
            recentTexts: recentHumanLines,
            charName: activeRole || '我',
            userLabel: checkOwnerChat(key) ? '主人' : lastIncomingMsg?.sender || '对方',
            maxChars: 460,
          })
      : '';
  const rawLoreLine = loreText ? `${loreText}\n\n` : '';
  const affectionGuideLine =
    !providerActive &&
    cfg.socialV2?.memoryV2?.enabled !== false &&
    cfg.socialV2?.affection?.enabled !== false &&
    cfg.socialV2?.affection?.llmEvalEnabled !== false
      ? affectionGuidance(cfg.socialV2?.affection?.injectPromptStyle, false)
      : '';
  const promptHints = resolveSessionPromptHintsV2(key);
  const proactiveLine = promptHints.proactiveHintEnabled
    ? thinShellActive
      ? ''
      : '【积极性】群里有你能接的话题就自然接一句；群友互聊、没你插嘴余地或没话可说时直接标已读潜水。\n\n'
    : '';
  const participationText = promptHints.participationHintEnabled ? formatParticipationV2(scopedSt, key) : '';
  const participationLine = !thinShellActive && participationText ? `${participationText}\n\n` : '';
  const antiAiLine = wakeTone(thinShellActive, lastIncomingMsg);
  const chatMode = cfg.agy?.backendMode || cfg.agy?.mode;
  const hasNativeSearchWeb = chatMode !== 'codex-cli' && !isExternalChatBackendMode(chatMode);
  const chineseThinkingLine =
    cfg.socialV2?.wake?.chineseThinkingEnabled !== false
      ? thinShellActive
        ? '【思考语言】内部思考用简短简体中文。\n\n'
        : hasNativeSearchWeb
          ? '【思考语言】内部思考（thinking）请用极简简体中文（勿用英文长段推理）；短句、复读、疑似台词、“人名/尊称+异常事件”（如“康神开播了”）、字母缩写（如 `kskbl`）即使没带“梗”字也视为疑似梗，**严禁按字面硬猜或只搜人名**，先看本地黑话，未命中则优先直接调内置只读 `search_web`（查询词优先 `"完整原话" 是什么梗`，查不到再查原话/缩写，最后才查人名实体；2~7 字短句加双引号如 `"老吴" 是什么梗 表情包 二次元`，**严禁把自身名字或“哈基米”拼进搜索词污染结果**），命中直接顺着接梗勿科普，查不到就自然回勿装懂；查群黑话/记忆用 `<lookup type="slang|memory" query="关键词"/>`；`[XXX收藏集_动作]` / `[XXX表情包_情绪]` 为装扮表情标签，按情绪互动即可。\n\n'
          : '【思考语言】内部思考（thinking）请用极简简体中文（勿用英文长段推理）；短句、复读、疑似台词、“人名/尊称+异常事件”（如“康神开播了”）、字母缩写（如 `kskbl`）即使没带“梗”字也视为疑似梗，**严禁按字面硬猜或只搜人名**，直接单轮输出 `<lookup type="web" query="\"完整原话\" 是什么梗"/>`（宿主自动按“本地黑话→完整原话+梗→原话/缩写→人名兜底”秒查，严禁把自身名字拼进搜索词），命中直接接梗勿科普，查不到自然回勿装懂；`[XXX收藏集_动作]` / `[XXX表情包_情绪]` 为装扮表情标签，按情绪互动即可。\n\n'
      : '';
  const {
    stickerGate,
    selfNameCandidates,
    intentSniff,
    suspectedMemeLine,
    stickerLine,
    kaomojiLine,
    qqFaceLine,
    imagegenAllowedForSession,
    hasCodexOrApi,
    imageGenLine,
    turnRefs,
    refImageLine,
    unreadImgIds,
    collectStickerHintLine,
    ttsSpontaneous,
    ttsLine,
    reminderLine,
    composerLine,
  } = buildWakeMediaHints({
    triggerUserId: String(lastIncomingMsg?.userId ?? lastIncomingMsg?.senderId ?? ''),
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
  });
  return Object.assign(turn, {
    intentSniff,
    selfNameCandidates,
    promptHints,
    proactiveLine,
    stickerGate,
    ttsSpontaneous,
    unreadImgIds,
    imagegenAllowedForSession,
    hasNativeSearchWeb,
    affectionGuideLine,
    rawLoreLine,
    antiAiLine,
    chineseThinkingLine,
    imageGenLine,
    refImageLine,
    ttsLine,
    reminderLine,
    composerLine,
    stickerLine,
    kaomojiLine,
    qqFaceLine,
    collectStickerHintLine,
    participationLine,
    suspectedMemeLine,
    turnRefs,
    hasCodexOrApi,
  });
}
function composeMediaHints(services, turn) {
  const { isCliProcessIdentityBound, v2ToolEnabled, cfg, checkOwnerChat } = services;
  const { st, key, intentSniff, lastIncomingMsg, scopedSt, reason, selfNameCandidates } = turn;
  const autoJoinedNcm = st.lastAutoJoinedNcmRoom && Date.now() - Number(st.lastAutoJoinedNcmRoom.at || 0) < 120_000 ? st.lastAutoJoinedNcmRoom : null;
  if (autoJoinedNcm) st.lastAutoJoinedNcmRoom = null;
  const ncmToolArgs = `key="${key}"${isCliProcessIdentityBound() ? '' : `, token="${st.agentToken}"`}`;
  const ncmAutoJoinLine = autoJoinedNcm
    ? `【网易云一起听已自动入房】系统后台刚刚已自动识别主人发来的一起听邀请并成功加入房间（roomId=${autoJoinedNcm.roomId}），严禁再次调用 ncm_room_join 重复进房！请直接自然回复主人，或按需调用 ncm_room_status(${ncmToolArgs}) 查看当前曲目。\n\n`
    : '';
  const musicLine =
    ncmAutoJoinLine +
    (intentSniff.needsSongTools && v2ToolEnabled('music')
      ? '【听歌与点歌】当消息里出现网易云音乐 / QQ 音乐链接、短链或 `[音乐分享 | ...]` 卡片时，先调 `music_listen(target, audioUrl?, token)` 获取双语歌词、封面、热评与受控音轨 `audio.filePath`，若 `audio.available` 为 true 则紧接着调 `read_file(Path=audio.filePath)` 真用耳朵听旋律、唱腔和编曲后再聊；想主动推歌/点歌时直接调 `qq_share_music(key, token, target="歌名 歌手", comment?, throughSeq?)` 分享歌曲，QQ 聊天分享 QQ 音乐默认发链接，明确要求卡片时加 format="card"。\n\n'
      : '');
  const boundBiliPeer =
    isGroupSessionKey(key) && lastIncomingMsg?.userId
      ? findBiliMemberBindingByGroupUser(cfg.bilibili, {
          platform: key.startsWith('wechat:') ? 'wechat' : 'qq',
          groupId: parsePlatformKey(key)?.id || '',
          userId: String(lastIncomingMsg.userId),
        })
      : null;
  const biliBindHint = boundBiliPeer
    ? `【跨端熟人识别】本轮发言群友「${boundBiliPeer.nickname || lastIncomingMsg?.sender || boundBiliPeer.userId}」对应已绑定的 B 站白名单好友 UID:${boundBiliPeer.mid}。\n\n`
    : '';
  const explicitBiliWatch =
    intentSniff.needsBili &&
    hasExplicitBiliWatchIntent({
      unreadMessages: st.unread,
      recentMessages: scopedSt.recentMessages,
      wakeReason: reason,
      isPrivate: isPrivateSessionKey(key),
      isOwner: checkOwnerChat(key),
      directedWake: isDirectedWakeReason(reason),
      selfNames: selfNameCandidates,
    });
  const biliDigestEnabled = Boolean(cfg.bilibili?.enabled && cfg.bilibili?.digestForwardEnabled);
  const biliDigestIncludeVideo = cfg.bilibili?.digestForwardIncludeVideo !== false;
  const biliDigestMaxSec = Number.isFinite(Number(cfg.bilibili?.digestForwardMaxVideoSec))
    ? Math.max(0, Math.round(Number(cfg.bilibili?.digestForwardMaxVideoSec)))
    : 300;
  const explicitBiliDigest = Boolean(
    explicitBiliWatch &&
    biliDigestEnabled &&
    hasExplicitBiliDigestIntent({
      unreadMessages: st.unread,
      recentMessages: scopedSt.recentMessages,
      wakeReason: reason,
      isPrivate: isPrivateSessionKey(key),
      isOwner: checkOwnerChat(key),
      directedWake: isDirectedWakeReason(reason),
      selfNames: selfNameCandidates,
    }),
  );
  const biliTokArg = isCliProcessIdentityBound() ? '' : `, token="${st.agentToken}"`;
  const biliDigestCapNote = biliDigestIncludeVideo
    ? biliDigestMaxSec > 0
      ? `（超过 ${biliDigestMaxSec}s 时宿主会自动仅打包链接与省流总结，不下载转码视频）`
      : '（宿主会优先附带未转码原生 MP4）'
    : '（当前配置仅打包文字与链接）';
  const biliLine =
    biliBindHint +
    (intentSniff.needsBili && v2ToolEnabled('biliReadVideo')
      ? explicitBiliWatch
        ? explicitBiliDigest
          ? `【省流打包合并转发（极速文本优先）】对方已明确要求省流/打包总结 B 站视频：\n1) **先调 \`bili_read_video(target, visual="none"${biliTokArg})\`**（1~2 秒拉取标题/UP/时长/字幕/热评，**不要一开始就下载或转码完整视频**）；\n2) 若字幕或简介已足够总结，直接进入第 3 步；仅当无字幕且必须看画面才能省流时，再补调 \`bili_read_video(target, visual="native"${biliTokArg})\` + \`read_file\`（或 \`visual="grid"\`）；\n3) 立即调用 \`qq_send_bili_digest_forward(key="${key}", target="BV号或链接", summary="结构化省流总结", title="视频标题", author="UP主", durationText="时长如03:45", throughSeq=快照readThroughSeq${biliTokArg})\` 一步打包发出${biliDigestCapNote}，发完仅输出「。」切勿再重复发文字总结。\n\n`
          : `【看 B 站视频（已确认明确指向意图）】对方已明确让你看 B 站视频/卡片：先调用 \`bili_read_video(target${biliTokArg})\` 解析信息并落盘本地 mp4（优先 720P；群友 10 分钟内完整看、超长自动拼头尾各 5 分钟，主人 30 分钟内完整看、超长自动拼头尾各 15 分钟）；若返回 \`video.filePath\` 则立即调 \`read_file(Path=video.filePath)\` 原生看画面听声音，看完后顺手调 \`bili_read_video(target, saveNote="关键画面/台词/梗点与观感"${biliTokArg})\` 写入 3 天看片笔记再在群里自然发表评论（本地视频仅缓存 1 天，3 天内再次聊到命中 \`alreadyWatched=true\` 时直接用看片笔记回复，切勿重复观看消耗 token）。\n\n${biliDigestEnabled ? '（提示：若群友要求省流或打包聊天记录，可直接调 `qq_send_bili_digest_forward` 打包链接+视频+总结发出。）\n\n' : ''}`
        : '【B 站链接克制】本轮群内出现了 B 站链接或小程序卡片，但群友并未明确 @ 你或要求你看视频：**严禁主动调用 `bili_read_video` 下载或用 `read_file` 看视频**，也不要强行抢答评片；仅凭已有标题随口搭话或直接潜水即可。\n\n'
      : '');
  const localVideoLine = buildLocalVideoTurnPromptLine({
    unreadMessages: st.unread,
    recentMessages: scopedSt.recentMessages,
    wakeReason: reason,
    key,
    isPrivate: isPrivateSessionKey(key),
    isOwner: checkOwnerChat(key),
    directedWake: isDirectedWakeReason(reason),
    selfNames: selfNameCandidates,
    getImagesEnabled: v2ToolEnabled('getImages'),
    cliBound: isCliProcessIdentityBound(),
    agentToken: st.agentToken,
  });
  const videoExtractLine =
    intentSniff.needsVideoExtract && v2ToolEnabled('sendExtractedVideo')
      ? `【外链视频提取发群】本轮检出微博/小红书/抖音/X 等外链视频或提取请求：若对方表示打不开外链、或请你把视频提取/搬运发到群里，直接调用 \`qq_extract_and_send_video(key="${key}", url="外链URL"${biliTokArg}, caption="简短回复", throughSeq)\` 一步提取 MP4 直发群聊并收尾；若对方明确 @ 你仅让你看该外链视频内容而无需发视频到群里，传 \`sendToChat=false\` 落盘后再调 \`read_file(Path=filePath)\` 观看；若群友仅随手分享链接且未点名也未说打不开，切勿主动提取刷屏。

`
      : '';
  return Object.assign(turn, {
    biliTokArg,
    musicLine,
    biliLine,
    localVideoLine,
    videoExtractLine,
    ncmToolArgs,
  });
}
function composeWakeProtocol(services, turn) {
  const { checkOwnerChat, cfg, getOwnerProactiveSchedule, ensureOwnerProactiveState, v2ToolEnabled, isCliProcessIdentityBound } = services;
  const {
    key,
    st,
    intentSniff,
    contextQuery,
    biliTokArg,
    fastTagEnabled,
    turnRoPolicy,
    preSleepEnabled,
    thinShellActive,
    tokenLine,
    affectionGuideLine,
    directText,
    useDiet,
    preSleepLine,
    fastStickerAttrDesc,
    onDemandActive,
    lazyToolHintLine,
    allowReplyWaitNow,
    replyLine,
    lastMsgUnfinished,
    wakeLine,
    dietCursor,
  } = turn;
  const ownerGuide = () => {
    let ownerProactiveGuideLine = '';
    if (checkOwnerChat(key) && cfg.socialV2?.proactive?.ownerPrivateEnabled === true) {
      const schedule = getOwnerProactiveSchedule();
      const hasCustomGoodnight = (Array.isArray(st.unread) ? st.unread : [])
        .slice(-4)
        .some((m) => m && !m.isSelf && containsGoodnightKeyword(m.plain || m.text, schedule?.goodnightKeywords));
      if (intentSniff.needsOwnerControl || hasCustomGoodnight) {
        ownerProactiveGuideLine = buildOwnerProactiveToolGuide(schedule, ensureOwnerProactiveState(st));
      }
    }
    if (checkOwnerChat(key) && isPrivateSessionKey(key) && cfg.remoteTask?.enabled === true && cfg.remoteTask?.allowChatDispatch !== false) {
      const ownerRemoteCue =
        /(?:派活|交给\s*agy|让\s*agy|叫\s*agy|远程任务|后台跑|后台改|去工作区|帮我改代码|帮我修|推到|推送到|任务进度|任务跑完|取消.*任务|停掉.*任务|\bT\d+\b)/i.test(
          contextQuery,
        );
      if (ownerRemoteCue) {
        ownerProactiveGuideLine += `【AGY 远程派活（主人私聊专属）】若主人明确要求将讨论好的任务交给 AGY 后台执行、续派、查状态或中止，可调用 qq_remote_task(key="${key}"${biliTokArg}, action="dispatch"|"status"|"cancel", task="整理后的完整目标与上下文", taskId?, fresh?, model?)；普通闲聊勿主动派活。\n\n`;
      }
    }
    return ownerProactiveGuideLine;
  };
  const ownerProactiveGuideLine = ownerGuide();
  const isReadOnlyFastTurn = Boolean(fastTagEnabled && turnRoPolicy.enforceTextReadOnly && !preSleepEnabled);
  const recallActionUnlocked = Boolean(
    intentSniff.needsReactionOrRecall &&
    (v2ToolEnabled('recallMessage') || v2ToolEnabled('reactEmoji')) &&
    (!turnRoPolicy.enforceActionGate || turnRoPolicy.allowedCategories?.includes('reactionOrRecall')),
  );
  const recallActionHint = recallActionUnlocked
    ? `【撤回/贴表情已按需解锁】本轮已放行 qq_recall_message(key="${key}"${biliTokArg}, messageId="待撤回的自身消息ID：优先取触发消息的 quotedMessageId，或 recent 中 isSelf 消息的 messageId") 与 qq_react_emoji(key="${key}"${biliTokArg}, messageId, emojiId)；调完动作后同轮直接输出 <cat-reply seq="快照readThroughSeq">...</cat-reply> 或 <cat-silent seq="快照readThroughSeq"/> 收尾（常规发话仍走标签，勿调 qq_send_text）。\n\n`
    : '';
  const effectiveTokenLine =
    (isReadOnlyFastTurn
      ? isCliProcessIdentityBound()
        ? `【目标会话】${key}${thinShellActive ? '' : '（本轮为免写工具极速直出回合，收尾请直接单轮输出 <cat-reply> / <cat-silent/> / <lookup/>。必要时可使用本轮已放行的辅助工具，本会话身份已由 CLI 绑定，传 key 并省略 token）'}\n\n`
        : `【目标会话】${key}${thinShellActive ? `（本轮工具 token="${st.agentToken}"）` : `（本轮已锁定发文字写工具，请单轮直出标签响应；调用本轮已放行的辅助工具时传 token="${st.agentToken}"）`}\n\n`
      : tokenLine) + recallActionHint;
  const effectiveAffectionGuideLine =
    fastTagEnabled && !preSleepEnabled && affectionGuideLine ? affectionGuidance(cfg.socialV2?.affection?.injectPromptStyle, true) : affectionGuideLine;
  const effPreSleepLine =
    thinShellActive || directText || !useDiet
      ? preSleepLine
      : preSleepEnabled
        ? preSleepLine
        : fastTagEnabled
          ? turnRoPolicy.enforceTextReadOnly
            ? `【极速只读续聊】延续本会话上方协议，单轮直出 \`<cat-reply seq="快照readThroughSeq"${fastStickerAttrDesc}>...</cat-reply>\` / \`<cat-silent seq="快照readThroughSeq"/>\` / \`<lookup/>\`。\n\n`
            : `【极速续聊】延续本会话上方协议，优先单轮直出 \`<cat-reply seq="快照readThroughSeq"${fastStickerAttrDesc}>...</cat-reply>\` 或 \`<cat-silent seq="快照readThroughSeq"/>\`。\n\n`
          : preSleepLine;
  const effLazyToolHintLine = useDiet || directText || onDemandActive ? '' : lazyToolHintLine;
  const effReplyLine = thinShellActive
    ? allowReplyWaitNow
      ? replyLine
      : ''
    : !directText && (!useDiet || allowReplyWaitNow || lastMsgUnfinished)
      ? replyLine
      : '';
  const effWakeLine = useDiet || thinShellActive ? '' : wakeLine;
  const effAffectionGuideLine = thinShellActive
    ? ''
    : !useDiet
      ? effectiveAffectionGuideLine
      : fastTagEnabled && !preSleepEnabled && affectionGuideLine
        ? '明显暖心或冒犯时可用 <cat-reply affection="+2" target="对方QQ号" reason="简短原因">，日常不填。\n'
        : '';
  const deltaSnapshotActive = Boolean(useDiet && cfg.socialV2?.fastPath?.deltaSnapshot !== false && dietCursor);
  return Object.assign(turn, {
    deltaSnapshotActive,
    effectiveTokenLine,
    effAffectionGuideLine,
    ownerProactiveGuideLine,
    effWakeLine,
    effLazyToolHintLine,
    effReplyLine,
    effPreSleepLine,
  });
}
function hasLaterSpeaker(turn, seq) {
  return seq > 0 && turn.lastIncomingMsg?.seq === seq && turn.scopedSt.recentMessages.some((row) => !row.isSelf && Number(row.seq) > seq);
}
function assembleWakeContext(services, turn) {
  const { hashDietTextSig, findV2MessageBySeq } = services;
  const {
    companionLine,
    scheduleLine,
    groupStyleLine,
    crossGroupLine,
    rawLoreLine,
    deltaSnapshotActive,
    dietCursor,
    dietMeta,
    onDemandActive,
    isLifeDetailQuery,
    st,
    providerActive,
    contextQuery,
    reason,
    roleLine,
    identityLine,
    initialPromptLine,
    antiAiLine,
    chineseThinkingLine,
    proactiveLine,
    preSleepLine,
    effectiveTokenLine,
    providerMemLine,
    effAffectionGuideLine,
    ownerProactiveGuideLine,
    effSharedMemLine,
    memoryLine,
    effWakeLine,
    imageGenLine,
    refImageLine,
    ttsLine,
    reminderLine,
    musicLine,
    biliLine,
    localVideoLine,
    videoExtractLine,
    composerLine,
    effLazyToolHintLine,
    effSqliteMemLine,
    episodeLine,
    stickerLine,
    kaomojiLine,
    qqFaceLine,
    carryoverLine,
    collectStickerHintLine,
    effReplyLine,
    participationLine,
    statusLine,
    suspectedMemeLine,
    timeSenseLine,
    useDiet,
    effPreSleepLine,
  } = turn;
  const allowAmbientOnDemand = !onDemandActive || isLifeDetailQuery;
  const visibleCompanion = allowAmbientOnDemand ? companionLine : '';
  const ambientContextBlock = visibleCompanion + groupStyleLine;
  const ambientContextSig = hashDietTextSig(ambientContextBlock);
  const { crossGroupSig, reuse, crossExplicit } = turn;
  const scheduleSig = allowAmbientOnDemand ? hashDietTextSig(turn.scheduleKey) : '';
  const loreSig = hashDietTextSig(rawLoreLine);
  const ambientSkipped = Boolean(
    deltaSnapshotActive && ambientContextSig && dietCursor?.lastAmbientContextSig === ambientContextSig && (Number(dietCursor?.ambientSkipStreak) || 0) < 3,
  );
  const crossGroupSkipped = Boolean(reuse && !crossExplicit && crossGroupSig && dietCursor?.lastCrossGroupSig === crossGroupSig);
  const loreSkipped = Boolean(deltaSnapshotActive && loreSig && dietCursor?.lastLoreSig === loreSig && (Number(dietCursor?.loreSkipStreak) || 0) < 3);
  if (dietMeta && typeof dietMeta === 'object') {
    if (scheduleSig) dietMeta.scheduleSig = scheduleSig;
    else delete dietMeta.scheduleSig;
    dietMeta.ambientContextSig = ambientContextSig;
    dietMeta.crossGroupSig = crossGroupSig;
    dietMeta.loreSig = loreSig;
    dietMeta.ambientSkipped = ambientSkipped;
    dietMeta.crossGroupSkipped = crossGroupSkipped;
    dietMeta.loreSkipped = loreSkipped;
  }
  const effCompanionLine = ambientSkipped ? '' : visibleCompanion;
  const rawPendingExtPrompt = st.pendingExtExtraPrompt;
  st.pendingExtExtraPrompt = null;
  const rawExtPromptText =
    !providerActive &&
    typeof rawPendingExtPrompt?.text === 'string' &&
    rawPendingExtPrompt.text.trim() &&
    Date.now() - Number(rawPendingExtPrompt.at || 0) < 60_000
      ? rawPendingExtPrompt.text.trim().slice(0, 1200)
      : '';
  const extExtraPromptText = onDemandActive ? filterExtensionExtraPromptOnDemand(rawExtPromptText, contextQuery, { wakeReason: reason }) : rawExtPromptText;
  const extExtraPromptLine = extExtraPromptText ? `${extExtraPromptText}\n\n` : '';
  const effScheduleLine = !scheduleSig || (reuse && scheduleSig === dietCursor?.lastScheduleSig) ? '' : scheduleLine;
  const effGroupStyleLine = ambientSkipped ? '' : groupStyleLine;
  const effCrossGroupLine = crossGroupSkipped ? '' : crossGroupLine;
  const loreLine = providerActive || loreSkipped ? '' : rawLoreLine;
  // 将固定不变的静态角色设定与行为契约严格置顶、易变秒级时间与未读状态后置，最大化免 CLI 云端 Prefix Cache 命中率
  const staticPrefixBlock = roleLine + identityLine + initialPromptLine + antiAiLine + chineseThinkingLine + proactiveLine + preSleepLine;
  // prettier-ignore
  const dynamicTurnBlock = effectiveTokenLine + providerMemLine + effAffectionGuideLine + ownerProactiveGuideLine + effSharedMemLine + memoryLine + effGroupStyleLine + effCrossGroupLine + effScheduleLine + effCompanionLine + extExtraPromptLine + effWakeLine + imageGenLine + refImageLine + ttsLine + reminderLine + musicLine + biliLine + localVideoLine + videoExtractLine + composerLine + effLazyToolHintLine + loreLine + effSqliteMemLine + episodeLine + stickerLine + kaomojiLine + qqFaceLine + carryoverLine + collectStickerHintLine + effReplyLine + participationLine + statusLine + suspectedMemeLine + timeSenseLine;
  const base = staticPrefixBlock + dynamicTurnBlock;
  const effBase = useDiet ? roleLine + initialPromptLine + effPreSleepLine + dynamicTurnBlock : base;
  const triggeredSeq = turn.triggerSeq;
  const triggeredMsg = triggeredSeq ? findV2MessageBySeq(st, triggeredSeq) : null;
  const triggeredAgo = triggeredMsg ? describeAge(triggeredMsg.time, Date.now()) : '';
  const triggeredLine = hasLaterSpeaker(turn, triggeredSeq)
    ? `（优先回应本群触发消息 seq=${triggeredSeq}，后续插话仅作上下文）`
    : triggeredAgo
      ? `（触发这条是 ${triggeredAgo} 前发的${triggeredMsg?.sender ? `，来自「${triggeredMsg.sender}」` : ''}，不是刚刚）`
      : '';
  return Object.assign(turn, { effBase, triggeredLine, loreLine, crossGroupLine: effCrossGroupLine });
}
function startWakeRuntime(parts, services, runtime) {
  const { checkOwnerChat, wakeRateLimitV2, log } = services;
  const deliverWake = createWakeDelivery(wakeDeliveryPorts(parts, isDirectedWakeReason), runtime, checkOwnerChat, wakeRateLimitV2, (key, reason) => {
    log(`[reserved2] 唤醒已入队 ${key}（${reason}），等待推理引擎就绪后补投`);
  });
  async function sendWakePromptV2(key, reason, scheduledAt = 0, retry = null, prepTicket = null, triggerSeqArg = 0) {
    const promptText = '';
    return deliverWake(key, reason, scheduledAt, retry, prepTicket, triggerSeqArg, promptText);
  }
  return { schedulerRuntime: initWakeRuntime(services, sendWakePromptV2), sendWakePromptV2 };
}
function createPokeHandler({ appendSocialV2PokeImpl }) {
  return function appendSocialV2Poke(key, opts) {
    return appendSocialV2PokeImpl(key, opts);
  };
}
