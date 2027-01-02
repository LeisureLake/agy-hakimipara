import { reserveSerpUpload } from '../serpapi-quota.js';
import { createImagePersistence } from './image-search-persistence.js';
import { createImageSearchCache, imageCacheKey } from './image-search-cache.js';
import { createSearchScheduler, specialistAllowed } from '../reverse-image-routing.js';
import { GoogleWebDetectionError } from '../google-web-detection.js';
import { evaluateReverseImageSearchAccess } from '../p2-enhancements.js';
import { readReverseImageSettings, reloadReverseImageSettings } from '../reverse-image-settings.js';
import { withTimeout } from './bootstrap-fs-and-lock.js';
import { resolveImageSearchPolicy } from '../v5/image-search-plugin.js';
function validSource({ event, kind, prep, id }, self) {
    if (event.post_type !== 'message' || event.message_type !== kind || event._channel && event._channel !== 'qq')
        return false;
    if (!self || event.user_id == null || String(event.user_id) === self)
        return false;
    if (event.sender?.user_id != null && String(event.sender.user_id) !== String(event.user_id))
        return false;
    if (prep.key !== 'qq:' + kind + ':' + id)
        return false;
    return kind === 'group' ? String(event.group_id) === String(id) : kind === 'private' && String(event.user_id) === String(id);
}
function naturalHint(text, segments) {
    if (text.length > 48 || !segments.some(s => isPhoto(s) || s?.type === 'reply')
        || segments.some(s => !['at', 'text', 'image', 'mface', 'reply'].includes(s?.type)))
        return null;
    if (segments.some(s => s?.type === 'reply') && segments.some(isPhoto))
        return null;
    const phrase = text.replace(/[?？!！。]$/u, '').replace(/^(?:请问|麻烦|请)[，, ]?/u, '');
    if (/^(?:这|这张图|这个截图)(?:是|出自)哪(?:部|个)(?:动漫|动画|番剧|番)$|^这是什么番$/u.test(phrase))
        return '动漫';
    if (/^这张图(?:的)?(?:画师|作者)是谁$|^这张图是谁画的$/u.test(phrase))
        return '插画';
    if (/^(?:帮我|帮忙)?(?:搜|查)(?:一下|下|一搜|一查)?这张图(?:片)?(?:的?(?:出处|来源))?$|^这张图(?:的)?(?:出处|来源)是(?:哪|什么)里?$/u.test(phrase))
        return '';
    if (/^(?:用)?(?:谷歌|Google)(?:搜|查)(?:一下|下)?(?:这张图(?:片)?|这个)$/iu.test(phrase))
        return '通用';
    return null;
}
// Never authorize a search from quoted text, an OCR result or a voice transcript.
function request(input, ports) {
    const { ticket, prep, event, kind } = input;
    if (!ticket.liveOneBot || ticket.recalled || ticket.staleQuote || prep.incomingChannel !== 'qq')
        return null;
    const segments = event.message;
    if (!Array.isArray(segments))
        return null;
    const parsed = parseCommand(segments, ports.stateDir);
    if (!parsed)
        return null;
    const self = String(event.self_id ?? ports.getSelfUserId() ?? '');
    if (!validSource(input, self))
        return null;
    if (kind === 'group' && !segments.some(s => s?.type === 'at' && String(s.data?.qq) === self))
        return null;
    return { self, segments, ...parsed };
}
function parseCommand(segments, stateDir) {
    const text = segments.filter(s => s?.type === 'text').map(s => s.data?.text).join('').trim();
    const match = /^(?:\/搜图|\/?以图搜图|\/?查图出处)(?:\s+(动漫|插画|通用))?(?:\s+([0-9]+))?$/u.exec(text);
    const hint = match ? match[1] || '' : naturalHint(text, segments);
    if (hint === null)
        return null;
    if (!match && !readReverseImageSettings(stateDir).naturalLanguageEnabled)
        return null;
    return { natural: !match, hint, index: Number(match?.[2] ?? 1) };
}
function permitted(settings, owner) {
    return (owner || settings.allowMembers) && settings.allowPublicUpload && evaluateReverseImageSearchAccess({
        config: { ...settings, allowedEngines: [settings.engine] }, engines: [settings.engine],
    }).allowed;
}
function sameSession(raw, { kind, id }, self) {
    if (raw.message_type && raw.message_type !== kind)
        return false;
    if (raw.self_id != null && String(raw.self_id) !== self)
        return false;
    const group = raw.group_id ?? raw.groupId;
    const uid = raw.sender?.user_id;
    const sender = raw.user_id ?? raw.userId ?? uid;
    if (uid != null && String(uid) !== String(sender))
        return false;
    if (kind === 'group')
        return String(group) === String(id);
    return group == null && privatePair(raw, String(sender), String(id), self);
}
// An outbound bot message is attributable to a private chat only if its recipient is known.
function privatePair(raw, sender, peer, self) {
    const target = raw.target_id ?? raw.targetId;
    if (sender === self)
        return String(target) === peer;
    return sender === peer && (target == null || String(target) === self);
}
// History can contain pictures folded in from other quotes. Fetch the exact message.
async function quotedSegments(bot, ref, input, self) {
    if (!/^-?[1-9]\d*$/.test(ref) || !Number.isSafeInteger(Number(ref)) || !bot.getMessage)
        return [];
    try {
        const raw = await withTimeout(bot.getMessage(Number(ref), { timeoutMs: 1500 }), 1800, 'search quote');
        if (!raw || raw.recalled || String(raw.message_id ?? raw.messageId) !== ref)
            return [];
        return Array.isArray(raw.message) && sameSession(raw, input, self) ? raw.message : [];
    }
    catch {
        return [];
    }
}
function sessionActive(ports, input) {
    const cfg = ports.getCfg();
    const key = input.prep.key;
    return ports.isSessionAllowedInCurrentMode(key) && !ports.ignoredSender(input.event.user_id, cfg)
        && !ports.isGroupMutedNow(key) && !ports.getSocialV2()?.paused && cfg?.socialV2?.tools?.getImages !== false;
}
function sameProvider(live, settings) {
    return Object.keys(settings).every(k => live[k] === settings[k]);
}
function guard(ports, input, job, bot, self, settings) {
    const { ticket, event, prep } = input;
    const epoch = bot._connectionEpoch;
    const httpEpoch = bot._httpEpoch;
    return () => {
        if (job.controller.signal.aborted || ticket.recalled || ticket.staleQuote || ports.getBot() !== bot
            || bot._connectionEpoch !== epoch || bot._httpEpoch !== httpEpoch
            || String(ports.getSelfUserId()) !== self || !sessionActive(ports, input))
            return false;
        const live = readReverseImageSettings(ports.stateDir);
        return sameProvider(live, settings) && permitted(live, prep.isOwner && ports.isOwnerUser?.(event.user_id, 'qq') === true);
    };
}
function admission(recent, key, msg, time, pending, settings) {
    while (recent.length && time - recent[0].time >= 60000)
        recent.shift();
    if (pending.has(key) || recent.some(r => r.key === key && r.msg === msg))
        return 'duplicate';
    if (recent.length >= 12 || pending.size >= 2)
        return 'busy';
    const cooling = recent.some(r => r.key === key && r.externalAt !== null && time - r.externalAt < 10000);
    if (cooling)
        return settings.cacheEnabled ? 'cachedOnly' : 'busy';
    return 'allow';
}
function configurationError(settings, hint, natural) {
    if (!natural && hint && hint !== '通用' && !specialistAllowed(settings, hint))
        return '未启用该专用搜图服务，请联系管理员或发送 /搜图 通用。';
    if (settings.engine === 'google_vision' && !settings.apiKey)
        return '请管理员先在控制台配置 Google Cloud Vision 密钥。';
    return null;
}
const busy = '搜图较频繁，请稍后再试。';
const isPhoto = (s) => s?.type === 'image' || s?.type === 'mface';
function selectedPhotos(bot, input, segments, refs, self) {
    const direct = segments.filter(isPhoto);
    const [ref] = refs;
    if (direct.length || refs.length !== 1 || !ref)
        return direct;
    if (input.ticket.quotes && !input.ticket.quotes.has(ref))
        return [];
    return quotedSegments(bot, ref, input, self).then(items => items.filter(isPhoto));
}
export function createReverseImageSearch(ports) {
    const { stateDir, fetchOneBotImage, now = Date.now } = ports;
    const scheduler = createSearchScheduler(ports);
    const cache = createImageSearchCache(now);
    const disk = createImagePersistence(stateDir || '.', now);
    let generation = 0;
    let stopped = false;
    const pending = new Map();
    const recent = [];
    const ready = stateDir ? reloadReverseImageSettings(stateDir).then(disk.configure).catch(() => undefined) : Promise.resolve();
    // A recall may beat the FIFO ticket. Retain only bounded, session-scoped IDs.
    const recalled = new Map();
    function recall(key, messageId) {
        if (messageId == null)
            return;
        cache.recall(key, messageId);
        const token = key + ':' + messageId;
        recalled.delete(token);
        recalled.set(token, now() + 120_000);
        if (recalled.size > 512)
            recalled.delete(recalled.keys().next().value);
        const job = pending.get(key);
        if (job && job.refs.includes(String(messageId)))
            job.controller.abort();
        if (stateDir)
            return disk.recall(key, messageId);
    }
    async function reset(close = false) {
        const version = ++generation;
        if (close)
            stopped = true;
        cache.clear();
        for (const job of pending.values())
            job.controller.abort();
        if (stateDir)
            await (close ? disk.close() : disk.configure(readReverseImageSettings(stateDir)));
        await scheduler.close();
        if (!stateDir || stopped || version !== generation || ports.getSocialV2()?.paused
            || ports.getCfg()?.socialV2?.tools?.getImages === false)
            return;
        scheduler.warm(readReverseImageSettings(stateDir));
    }
    function start(input) {
        if (stopped || !stateDir || !fetchOneBotImage)
            return null;
        const command = request(input, ports);
        if (!command)
            return null;
        const settings = readReverseImageSettings(stateDir);
        if (!settings.enabled)
            return null;
        const { self, segments, index, hint } = command;
        const { event, prep: { key, isOwner } } = input;
        const bot = ports.getBot();
        if (!bot || !permitted(settings, isOwner))
            return Promise.resolve();
        const refs = segments.filter(s => s?.type === 'reply' && s.data?.id != null).map(s => String(s.data?.id));
        const msg = String(event.message_id ?? event.msg_id);
        const job = { refs: [...refs, msg], controller: new AbortController() };
        const version = generation;
        const valid = guard(ports, input, job, bot, self, settings);
        const current = () => version === generation && valid();
        const refreshAccess = async () => {
            await reloadReverseImageSettings(stateDir);
            return current();
        };
        if (!current())
            return Promise.resolve();
        const time = now();
        if (job.refs.some(ref => (recalled.get(key + ':' + ref) ?? 0) > time))
            return Promise.resolve();
        const status = admission(recent, key, msg, time, pending, settings);
        if (status === 'duplicate')
            return Promise.resolve();
        const opts = { ai: false, checkCurrentTarget: current };
        const reply = async (text) => {
            await reloadReverseImageSettings(stateDir);
            if (current())
                await ports.sendToQQ(key, text, opts);
        };
        if (status === 'busy')
            return reply(busy);
        let download = null;
        let effectiveHint = hint;
        const search = async (buffer, attempt) => {
            const cacheId = imageCacheKey({ key, self, user: String(event.user_id), hint: effectiveHint, settings, buffer });
            // Bind every hit in both tiers so recalling the newer request evicts the older result.
            const local = cache.get(cacheId, job.refs);
            const cached = await disk.get(cacheId, key, job.refs, settings) ?? local;
            if (cached)
                return cached;
            if (status === 'cachedOnly')
                return busy;
            if (!current())
                return null;
            attempt.externalAt = now();
            const result = await scheduler.run({
                settings, buffer, hint: effectiveHint, current, refreshAccess, signal: job.controller.signal,
                reserve: async () => await refreshAccess() && await reserveSerpUpload(stateDir, settings, now(), current) && await refreshAccess(),
                ffmpegPath: ports.getCfg()?.socialV2?.voice?.ffmpegPath,
            });
            if (!current())
                return null;
            cache.put(cacheId, result, key, job.refs);
            await disk.put(cacheId, result, key, job.refs, settings, String(event.user_id));
            return result || 'Google Lens 没有找到匹配链接，请换张更清晰的图片再试。';
        };
        const run = async () => {
            if (ports.extensionManager) {
                const policyPlan = await resolveImageSearchPolicy(ports.extensionManager, settings, {
                    isGroup: input.kind === 'group',
                    natural: command.natural,
                    hint,
                });
                if (!current() || !policyPlan.allow)
                    return;
                effectiveHint = policyPlan.hint;
            }
            const error = configurationError(settings, effectiveHint, command.natural);
            if (error)
                return reply(error);
            const photos = selectedPhotos(bot, input, segments, refs, self);
            const source = Array.isArray(photos) ? photos : await photos;
            if (!current())
                return;
            const pictures = ports.extractMediaFromSegments(source).filter(m => m.kind === 'image' || m.kind === 'sticker');
            if (!pictures.length)
                return reply('请随图发送 /搜图，或引用目标图片后发送 /搜图。群聊还需 @机器人。');
            const selected = command.natural && pictures.length !== 1 ? undefined : pictures[index - 1];
            if (!selected)
                return reply('本条消息有 ' + pictures.length + ' 张图，请用 /搜图 1 这样的格式指定序号。');
            if (recent.length >= 12)
                return reply(busy);
            const attempt = { time: now(), key, msg, externalAt: null };
            recent.push(attempt);
            let response;
            try {
                const task = Promise.resolve(fetchOneBotImage(selected, { sessionKey: key }));
                download = task;
                const result = await withTimeout(task, 12000, 'search image');
                download = null;
                await reloadReverseImageSettings(stateDir);
                if (!current())
                    return;
                if (!result?.buffer)
                    return reply('无法读取这张图片，可能已过期，请重新发图。');
                response = await search(result.buffer, attempt);
            }
            catch (err) {
                response = err instanceof GoogleWebDetectionError ? err.message : '读取图片失败，请稍后再试。';
            }
            if (response)
                return reply(response);
        };
        pending.set(key, job);
        return run().finally(() => {
            // Timeout only stops waiting. Keep the slot reserved until OneBot actually settles.
            const release = () => pending.delete(key);
            if (download)
                void download.then(release, release);
            else
                release();
        });
    }
    return {
        start, recall, ready,
        refresh: () => { void reset().catch(() => undefined); },
        close: () => reset(true),
    };
}
