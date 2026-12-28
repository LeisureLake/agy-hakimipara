import { parsePlatformKey } from './platform-key.js';
// Routing data stays inside the adapter. Do not include credentials, owner
// bindings or platform identifiers in the public plugin message.
export function botConversation(platform, { bot, group, chat, thread }) {
    if (platform !== 'telegram' && platform !== 'discord')
        throw new TypeError('Unsupported bot platform');
    const channelId = [platform, bot, group ? 'group' : 'dm', chat].join(':');
    return { channelId, sessionKey: 'ext:bot~' + channelId + (thread ? ':' + thread : '') };
}
export function channelRoute(sessionKey) {
    const native = parsePlatformKey(sessionKey);
    if (native)
        return { platform: native.platform || 'qq', kind: native.kind };
    const bot = /^ext:bot~(telegram|discord):[^:~]+:(dm|group):[^:~]+(?::[^:~]+)?$/.exec(sessionKey);
    return bot ? { platform: bot[1], kind: bot[2] === 'group' ? 'group' : 'private' } : null;
}
export function channelMessage(sessionKey, text, source = 'message') {
    const route = channelRoute(sessionKey);
    if (!route)
        return null;
    return Object.freeze({ version: 1, ...route, source, text: String(text ?? '') });
}
