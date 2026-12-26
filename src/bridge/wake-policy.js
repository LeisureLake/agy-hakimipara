export function evaluateSilence({
  cfg, silenceJudge, semanticAux, key, reason, plainContent, recentMessages, isDirect,
  senderId = '', mentionedUserIds = [], replyToUserId = '', selfUserId = '', selfNames = [],
}) {
  const sjDriver = cfg.socialV2?.silenceJudge?.judgeDriver || 'hybrid';
  const useLlmSilence = Boolean(
    sjDriver !== 'rule-only'
    && cfg.semanticAux?.enabled
    && (cfg.semanticAux?.llmSilenceJudgeEnabled || sjDriver === 'llm-all')
  );
  return silenceJudge.evaluateAsync({
    backgroundShadow: true,
    key,
    reason,
    text: plainContent,
    recentMessages,
    isDirect,
    senderId,
    mentionedUserIds,
    replyToUserId,
    selfUserId,
    selfNames,
    llmJudge: useLlmSilence ? (args) => semanticAux.judgeSilenceWithLlm(args) : null,
  });
}

export function allowsDirectAt({
  cfg, reason, incoming, ticket, incomingChannel, kind, event, receivedAt,
  explicitAtSelfForRepeat, selfUserId, quoteTargetIsSelf, mediaList, allForwardIds,
}) {
  // atMention 还可能来自引用。只有正常入站、刚刚通过去重及全部消息钩子的
  // 单条显式 @ + 纯文字才附带一次性提示；不写入快照、排队项或回放。
  return Boolean(cfg.socialV2?.fastPath?.directAtTurbo === true && reason === 'atMention'
    && incoming && ticket.liveOneBot && !ticket.recalled && !ticket.previous
    && ticket.lane?.pending.size === 1 && incomingChannel === 'qq' && kind === 'group'
    && event.post_type === 'message' && event.message_type === 'group' && event.sub_type === 'normal'
    && Math.abs(receivedAt - Number(event.time) * 1000) <= 5000
    && /^-?[1-9]\d*$/.test(ticket.id) && /^[1-9]\d*$/.test(String(event.user_id))
    && explicitAtSelfForRepeat && String(event.self_id) === String(selfUserId)
    && Array.isArray(event.message) && event.message.length === 2 && event.message[0]?.type === 'at'
    && event.message[1]?.type === 'text' && typeof event.message[1].data?.text === 'string'
    && !quoteTargetIsSelf && !mediaList.length && !allForwardIds.length);
}
