import { fallbackChannel } from '../runtime-error-telemetry.js';
import { lookupFriendProactiveConfig } from '../friend-proactive.js';
import { parsePlatformKey, isGroupSessionKey, isPrivateSessionKey } from '../platform-key.js';
import { buildFactCheckDirective } from '../fact-check.js';
import { buildTailPersonaAnchor, evaluateTurnMicroTactic } from '../turn-micro-tactics.js';
import { isTimerWakeReason, buildOwnerProactiveOrAlarmPromptV2, trimOverBudgetWakePromptV2 } from './wake-scheduler-runtime.js';
export function wakeTone(thin, speaker) {
  if (thin) return '';
  const { mode } = evaluateTurnMicroTactic({ latestText: speaker?.plain || speaker?.text || '' });
  if (mode === 'help' || mode === 'sad_advice') return '【接话】保留角色语气，先回应具体问题，信息不足时问清关键条件。\n\n';
  return '【反AI味】你不是客服：不用有求必应，可以装傻、已读乱回、拒绝推荐；少用“一绝/真管用/保证/绝对”这类词。\n\n';
}
export function renderWakeReason(services, turn) {
  const { pendingFactCheckByKey, pendingIdiomByKey, pendingNcmEventByKey, ncmTogether } = services;
  const {
    reason,
    preSleepEnabled,
    effBase,
    key,
    preSleepMs,
    fastTagEnabled,
    turnRoPolicy,
    st,
    ncmToolArgs,
    directText,
    useDiet,
    triggeredLine,
    directSeq,
    stickerGate,
  } = turn;
  const fastReadOnly = fastTagEnabled && turnRoPolicy.enforceTextReadOnly;
  let resultPrompt = '';
  const describeMusicEvent = () => {
    const ev = pendingNcmEventByKey.get(key) || null;
    pendingNcmEventByKey.delete(key);
    const rm = ev?.room || ncmTogether.getState()?.room || {};
    const card = ev?.cachedCard || (rm.songId ? ncmTogether.getSongCard(rm.songId) : null);
    const cacheGuide = card
      ? `该曲目已命中 Song ID(${rm.songId}) 永久听感卡片缓存（曲风：${card.style || '未知'}；氛围：${card.mood || '未知'}；摘要：${card.summary || card.highlights || '已缓存'}），无需再拉取音频（0 音频消耗），可直接用 ncm_room_status(${ncmToolArgs}) / ncm_get_lyrics(${ncmToolArgs}) 看当前秒数歌词并决定是否和主人聊两句。`
      : `该曲目 Song ID(${rm.songId || '未知'}) 尚未缓存听感卡片，可调用 ncm_analyze_track(songId="${rm.songId || ''}", ${ncmToolArgs}) 拉取收听音频并用 read_file 原生收听，随后调用 ncm_analyze_track(action="save_card", songId="${rm.songId || ''}", card=听感卡片, ${ncmToolArgs}) 永久保存卡片。`;
    resultPrompt = `${effBase}【唤醒 · 网易云一起听切歌同步】${key}\n当前房间正在播放：《${rm.name || '未知曲目'}》 - ${rm.artist || '未知歌手'}（Song ID: ${rm.songId || '未知'}）。\n${cacheGuide}\n你有真正想分享的听感再自然发消息；若只想安静陪听不打断，直接仅输出单个句号「。」结束本轮。`;
  };
  if (reason === 'bootstrap') {
    if (!preSleepEnabled) {
      resultPrompt = `${effBase}【引导唤醒】你已接入 QQ 会话 ${key}（二代混合极速模式）。\n上方已给出你的角色设定与状态，下方已附带【本次消息快照】：若无需看图/查历史，可直接单轮输出 <cat-reply seq="快照readThroughSeq">回复内容</cat-reply>（或调用 qq_send_message 带 throughSeq）一步完成回复与收尾；若无需回应，直接输出 <cat-silent seq="快照readThroughSeq"/>（或调用 qq_mark_read）结束回合。`;
    } else {
      resultPrompt = `${effBase}【引导唤醒】你已接入 QQ 会话 ${key}。\n当前是二代仿真模式：你的文本输出不会自动发送到 QQ，所有发言必须通过工具完成。\n请先调用 qq_get_prompt 查看角色、推荐值、可用工具和状态；有待回应的消息先按首回复节奏处理，最后才用 qq_set_wake_config 设置你希望如何被唤醒。`;
    }
  } else if (reason === 'timeout') {
    resultPrompt = `${effBase}【唤醒】${key}\n原因：你设置的有限潜水时间已到；在你规定的时间内没有任何一项条件被触发，只是因为时间到了所以你被唤醒。\n你可以查看消息，或继续设置新的唤醒条件。`;
  } else if (reason === 'replyCheck') {
    const checkTail = preSleepEnabled
      ? `先调用 qq_wait_for_messages(timeoutMs=${preSleepMs}) 完成沉睡前观察后再收尾。`
      : '直接调用 qq_mark_read(throughSeq) 一步收尾结束回合（严禁输出总结文字）。';
    resultPrompt = `${effBase}【回复检查】${key}\n原因：你刚刚发送过消息，现在回来检查是否有人回复。\n已有回复时直接处理；如果没人回你，不用硬补一句，${checkTail}`;
  } else if (reason === 'proactiveCheck' || reason === 'ownerEventAlarm' || reason === 'ownerMorningAlarm') {
    resultPrompt = renderProactiveReason(services, turn);
  } else if (reason === 'poke') {
    resultPrompt = `${effBase}【唤醒】${key}\n原因：有人拍了一拍（可能拍了你，也可能拍了别人）。\n先看未读/最近消息里的 [拍一拍] 事件：如果是拍你，可以自然回应一句（想顺手拍回去可直接在标签加 poke="对方QQ号或昵称"，如 <cat-reply seq="快照readThroughSeq" poke="对方昵称">回应内容</cat-reply>，或只回拍不说话 <cat-silent seq="快照readThroughSeq" poke="对方昵称"/>，也可调 qq_send_poke(key, targetUserId, throughSeq)）；如果是拍别人，觉得有趣也可以接梗。除了回应，偶尔也可以主动戳一下正在聊的人/熟人，像真人手贱/提醒/逗一下，但别频繁。不想接就直接 <cat-silent seq="快照readThroughSeq"/> 安静收尾。`;
  } else if (reason === 'group_increase') {
    const giFinish = fastReadOnly
      ? '直接输出 <cat-reply seq="快照readThroughSeq">欢迎内容</cat-reply>；若群里冷场或不想插话，输出 <cat-silent seq="快照readThroughSeq"/> 收尾。'
      : '用符合人设的简短语气欢迎一下新人（并用 throughSeq 一步收尾）；若群里刚好冷场或不想插话，也可 qq_mark_read 或 <cat-silent seq="快照readThroughSeq"/> 收尾。';
    resultPrompt = `${effBase}【唤醒】${key}\n原因：有新成员加入群聊。\n查看未读消息里的 [新人入群] 事件，${giFinish}`;
  } else if (reason === 'fact_check' || reason === 'fact_check_auto') {
    const pendingFc = pendingFactCheckByKey.get(key);
    const recentUnread = Array.isArray(st.unread) ? st.unread.slice(-5) : [];
    const recentFwdIds = [...new Set(recentUnread.flatMap((m) => (Array.isArray(m?.forwardIds) ? m.forwardIds : [])))];
    const recentHasMedia = recentUnread.some((m) => m?.hasMedia || (Array.isArray(m?.media) && m.media.length > 0));
    const isFcAuto = reason === 'fact_check_auto';
    let directiveText =
      pendingFc?.directive ||
      buildFactCheckDirective({
        mode: isFcAuto ? 'auto' : 'manual',
        sender: '群友',
        hasForward: recentFwdIds.length > 0,
        forwardIds: recentFwdIds.map(String),
        hasMedia: recentHasMedia,
        enforceTextReadOnly: Boolean(turnRoPolicy.enforceTextReadOnly),
        fastTagEnabled: Boolean(fastTagEnabled),
      });
    if (pendingFc?.directive && turnRoPolicy.enforceTextReadOnly) {
      directiveText = directiveText.replace(
        /4\.\s*(?:反杠精铁律|主动求真收尾)[^\n]*/,
        isFcAuto
          ? '4. 反杠精铁律（零写安全省流模式）：当前为自动静默嗅探且禁止调用 qq_send_message / qq_mark_read——只有在查证后确凿属于「❌ 谣言 / ⚠️ 夸大/断章取义 / 🕒 旧闻翻炒」时才输出 `<cat-reply seq="快照readThroughSeq">辟谣内容</cat-reply>`；若内容属实或暂无定论，直接输出 `<cat-silent seq="快照readThroughSeq"/>` 闭嘴潜水！'
          : '4. 主动求真收尾（零写安全省流模式）：无论属于五档中的哪一档，查证后都直接输出 `<cat-reply seq="快照readThroughSeq">求真答复</cat-reply>` 给出清晰答复（严禁调用 qq_send_message）。',
      );
    }
    resultPrompt = `${effBase}【唤醒 · 基米求真任务】${key}\n原因：${reason}\n${directiveText}`;
  } else if (reason === 'idiom_analyze') {
    const pendingIdiom = pendingIdiomByKey?.get(key);
    if (pendingIdiom) pendingIdiomByKey.delete(key);
    const isFresh = pendingIdiom && Date.now() - (pendingIdiom.at || 0) <= 120_000;
    const directiveText = isFresh
      ? pendingIdiom.directive
      : '请查看未读消息里的成语查询请求，核实准确拼音、含义与一条现代样句后，按纯文本「📖 成语（拼音） / 【释义】 / 【样句】」格式简洁回复。';
    const finishTip = fastReadOnly
      ? '完成后请直接输出 <cat-reply seq="快照readThroughSeq">回复内容</cat-reply>（若需先联网核实，调用 web_search 后再输出标签，严禁调用 qq_send_message）。'
      : fastTagEnabled
        ? '完成后请直接单轮输出 <cat-reply seq="快照readThroughSeq">回复内容</cat-reply>（若需先联网核实，调用 web_search 后再回复；已调 qq_send_message 收尾则仅输出单个句号「。」）。'
        : '请调用 qq_send_message 带上 throughSeq 回复并完成收尾，结束后仅输出单个句号「。」。';
    resultPrompt = `${effBase}【唤醒 · 成语解析任务】${key}\n原因：idiom_analyze\n${directiveText}\n${finishTip}`;
  } else if (/^(?:ncmSoloOpen|ncm_solo_open)\b/i.test(reason)) {
    const ev = pendingNcmEventByKey.get(key) || null;
    pendingNcmEventByKey.delete(key);
    const bjFmt = (ts) => (ts ? new Date(Number(ts) + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19) : '未知');
    const trackFact = ev?.track?.title ? `；本机当前曲目：《${ev.track.title}》${ev.track.artist ? ` - ${ev.track.artist}` : ''}` : '';
    resultPrompt = `${effBase}【唤醒 · 网易云客观事件】${key}\n客观事实：当前北京时间 ${bjFmt(Date.now())}；上次与主人聊天时间 ${st.lastIncomingAt ? bjFmt(st.lastIncomingAt) : '无近期记录'}；主人刚刚于北京时间 ${bjFmt(ev?.openedAt || Date.now())} 打开了本机网易云音乐客户端（当前尚未在一起听房间中${trackFact}）。\n请结合当前作息时段、上次聊天语境（例如是否刚说过晚安或正在忙碌）以及你的人设自主决定是否主动发消息（或调用 ncm_room_join(${ncmToolArgs}) 创建一起听房间邀请主人）；若判断不宜打扰，直接仅输出单个句号「。」安静结束本轮。`;
  } else if (/^(?:ncmTrackChange|ncm_track_change|ncmInviteAuto|ncm_invite_auto)\b/i.test(reason)) {
    describeMusicEvent();
  } else if (directText) {
    resultPrompt = `${effBase}【${useDiet ? '续聊唤醒' : '唤醒'}】${key}（${reason}）${triggeredLine}\n按角色决定是否参与。发言用 <cat-reply seq="${directSeq}">回复</cat-reply>（多条用 ||，仅回复旧消息加 reply="messageId"${stickerGate.allowed ? '，配表情可加 sticker="表情ID"' : ''}），不回应则用 <cat-silent seq="${directSeq}"/>。需要实际操作时按授权调用工具。`;
  } else if (useDiet && !preSleepEnabled && fastTagEnabled) {
    resultPrompt = `${effBase}【续聊唤醒】${key}（${reason}）${triggeredLine}\n处理下方增量消息并单轮直出 <cat-reply seq="快照readThroughSeq">回复</cat-reply>（多气泡 ||）或 <cat-silent seq="快照readThroughSeq"/>；仅指向非最新消息时传 reply。`;
  } else {
    const finishGuide = preSleepEnabled
      ? '决定潜水前必须按上面的【沉睡前强制等待】先等够观察窗口。'
      : fastTagEnabled
        ? '无需调用看图/查询工具时，请直接单轮输出 <cat-reply seq="快照readThroughSeq">你的回复</cat-reply>（多气泡用 || 分隔）或 <cat-silent seq="快照readThroughSeq"/> 零工具往返秒回；若已调 qq_send_message / qq_mark_read 收尾，则仅输出单个句号「。」结束本轮（勿重复发或写总结）。'
        : '发言请优先用 qq_send_message 带上 throughSeq 一步完成收尾；不发言直接调 qq_mark_read(throughSeq) 结束回合，结束后请仅输出单个句号「。」结束本轮（不要输出任何总结文字）。';
    resultPrompt = `${effBase}【唤醒】${key}\n原因：${reason}${triggeredLine}\n【行动前】先看下方【本次消息快照】：有没有人直接找你？你有没有真正想说的？\n【引用：只在必要时用】只有指向非最新消息时才传 replyToMessageId，其他情况不要引用。\n${finishGuide}`;
  }
  return Object.assign(turn, { resultPrompt });
}
const NON_CHAT_REASONS = new Set(['poke', 'group_increase', 'fact_check', 'fact_check_auto', 'idiom_analyze']);
export function applyChatStyle(services, turn) {
  const { cfg, sqliteMemory, roleForWake } = services;
  const { reason, providerActive, lastIncomingMsg, key, recentHumanLines, scopedSt, rolePick, activeRole, contextQuery, st } = turn;
  let { resultPrompt } = turn;
  const isOrdinaryChatWake = !isTimerWakeReason(reason) && !NON_CHAT_REASONS.has(reason);
  if (isOrdinaryChatWake) {
    let speakerAffection = 20;
    if (!providerActive && lastIncomingMsg && cfg.socialV2?.memoryV2?.enabled !== false && typeof sqliteMemory?.getMemberAffinity === 'function') {
      try {
        const parsedAffKey = parsePlatformKey(key);
        const gid = parsedAffKey?.kind === 'group' ? parsedAffKey.id : 'private';
        const uid = parsedAffKey?.kind === 'private' ? parsedAffKey.id : String(lastIncomingMsg.userId ?? lastIncomingMsg.senderId ?? '').trim();
        if (uid) speakerAffection = sqliteMemory.getMemberAffinity(key.startsWith('wechat:') ? 'wechat:' + gid : gid, uid);
      } catch (cause) {
        fallbackChannel.publish('bridge.wake-prompt-and-scheduler:lookup:buildWakePromptV2.parsePlatformKey', cause);
      }
    }
    const microTactic = evaluateTurnMicroTactic({
      latestText: lastIncomingMsg ? String(lastIncomingMsg.plain || lastIncomingMsg.text || '') : '',
      recentHumanTexts: recentHumanLines,
      isGroup: isGroupSessionKey(key),
      affectionScore: speakerAffection,
    });
    if (microTactic.line) {
      resultPrompt += `\n${microTactic.line}`;
    }
    const recentSelfReplies = (Array.isArray(scopedSt.recentMessages) ? scopedSt.recentMessages : [])
      .filter((m) => m && m.isSelf)
      .slice(-5)
      .map((m) => String(m.plain || m.text || ''));
    const fullRoleForAnchor = providerActive
      ? ''
      : rolePick?.full
        ? rolePick.text
        : typeof roleForWake === 'function'
          ? roleForWake(key, { forceFull: true, readOnly: true })?.text || ''
          : '';
    const tailAnchor = providerActive
      ? ''
      : buildTailPersonaAnchor({
          roleName: activeRole,
          roleText: fullRoleForAnchor,
          latestQuery: contextQuery,
          recentSelfReplies,
          turnCount: Number(st.wakeConfig?.wakeCount) || 0,
        });
    if (tailAnchor) {
      resultPrompt += tailAnchor;
    }
  }
  return Object.assign(turn, { resultPrompt });
}
export function finalizeWakePrompt(services, turn) {
  const { v2ToolEnabled } = services;
  const {
    resultPrompt,
    maxPromptChars,
    effBase,
    useDiet,
    identityLine,
    antiAiLine,
    effectiveTokenLine,
    effPreSleepLine,
    imageGenLine,
    refImageLine,
    turnRefs,
    hasCodexOrApi,
    episodeLine,
    roleLine,
    ttsLine,
    reminderLine,
    musicLine,
    biliLine,
    localVideoLine,
    videoExtractLine,
    qqFaceLine,
    initialPromptLine,
    effReplyLine,
    carryoverLine,
    loreLine,
    effSqliteMemLine,
    effSharedMemLine,
    timeSenseLine,
    dietMeta,
    auditSections,
    proactiveLine,
    statusLine,
    effWakeLine,
    participationLine,
    providerActive,
    providerMemLine,
    memoryLine,
    crossGroupLine,
    stickerLine,
    collectStickerHintLine,
  } = turn;
  if (resultPrompt.length > maxPromptChars) {
    return trimOverBudgetWakePromptV2({
      resultPrompt,
      effBase,
      maxPromptChars,
      useDiet,
      identityLine,
      antiAiLine,
      effectiveTokenLine,
      effPreSleepLine,
      imageGenLine,
      refImageLine,
      turnRefs,
      hasCodexOrApi,
      v2ToolEnabled,
      episodeLine,
      roleLine,
      optionalSections: [
        ttsLine,
        reminderLine,
        musicLine,
        biliLine,
        localVideoLine,
        videoExtractLine,
        qqFaceLine,
        initialPromptLine,
        effReplyLine,
        carryoverLine,
        loreLine,
        effSqliteMemLine,
        effSharedMemLine,
        timeSenseLine,
      ],
      dietMeta,
      auditSections,
    });
  }
  if (auditSections && typeof auditSections === 'object') {
    const effIdentityLine = useDiet ? '' : identityLine;
    const effAntiAiLine = useDiet ? '' : antiAiLine;
    const effProactiveLine = useDiet ? '' : proactiveLine;
    const tailLen = Math.max(0, resultPrompt.length - effBase.length);
    const guideParts =
      effIdentityLine +
      effectiveTokenLine +
      initialPromptLine +
      effAntiAiLine +
      effProactiveLine +
      imageGenLine +
      effReplyLine +
      statusLine +
      effWakeLine +
      participationLine +
      effPreSleepLine +
      timeSenseLine +
      resultPrompt.slice(resultPrompt.length - tailLen);
    auditSections.role = roleLine;
    auditSections.sqliteMemory = providerActive ? providerMemLine : effSqliteMemLine;
    auditSections.sharedMemory = effSharedMemLine;
    auditSections.legacyMemory = memoryLine + crossGroupLine + carryoverLine;
    auditSections.stickers = stickerLine + collectStickerHintLine;
    auditSections.systemGuide = guideParts;
  }
  return resultPrompt;
}
function renderProactiveReason(services, turn) {
  const { checkOwnerChat, getOwnerProactiveSchedule, ensureOwnerProactiveState, ownerProactiveScheduler, companionState, agyDailySchedule, sqliteMemory, cfg } =
    services;
  const { reason, key, scopedSt, effBase, providerActive, sqliteMemText, sharedMemLine, ownerCircContext } = turn;
  let resultPrompt = buildOwnerProactiveOrAlarmPromptV2({
    key,
    reason,
    st: scopedSt,
    effBase,
    checkOwnerChat,
    getOwnerProactiveSchedule,
    ensureOwnerProactiveState,
    ownerProactiveScheduler,
    companionState: providerActive ? null : companionState,
    agyDailySchedule: providerActive ? null : agyDailySchedule,
    sqliteMemory: providerActive ? null : sqliteMemory,
    allowApprovedTopics: !providerActive && cfg.socialV2?.memoryV2?.enabled !== false,
    sqliteMemText,
    sharedMemLine,
    ownerCircContext,
  });
  if (reason === 'proactiveCheck' && isPrivateSessionKey(key) && !checkOwnerChat(key)) {
    const friendCfg = lookupFriendProactiveConfig(cfg, key);
    if (friendCfg?.remark) {
      resultPrompt += `\n【对该好友的主动搭话备注】${friendCfg.remark}`;
    }
  }
  return resultPrompt;
}
