// Deliberately omit transport payloads, credentials and identity bindings.
export function channelMessage(sessionKey, text, source = 'message') {
  const match = /^(?:(qq|wechat):)?(group|private):/.exec(sessionKey);
  const bot = /^ext:bot~(telegram|discord):[^:]+:(dm|group):/.exec(sessionKey);
  if (!match && !bot) return null;
  return Object.freeze({
    version: 1,
    platform: bot?.[1] || match?.[1] || 'qq',
    kind: (bot || match)[2] === 'group' ? 'group' : 'private',
    source,
    text: String(text ?? ''),
  });
}
