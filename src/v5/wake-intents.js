import { sniffOptionalChatToolIntents } from '../optional-chat-tool-intents.js';
import { authorizeGeneratedImageTask } from '../generated-preview.js';
import { detectSuspectedMeme } from '../meme-suspect.js';
function speakerOf(row) {
    return String(row?.userId ?? row?.senderId ?? '').trim();
}
// Preserve the latest-message fallback for stale sequence numbers. An existing
// recalled or self-authored target cannot identify a human speaker.
export function wakeSpeaker(recent = [], unread = [], triggerSeq = 0) {
    const human = (m) => m && !m.isSelf && !m.recalled;
    const matches = (m) => m && m.seq === triggerSeq;
    const explicit = triggerSeq > 0 ? unread.find(matches) ?? recent.find(matches) : undefined;
    const target = explicit ?? unread.findLast(human) ?? recent.findLast(human);
    const lastIncomingMsg = target && human(target) ? target : undefined;
    const speakerId = speakerOf(lastIncomingMsg);
    const index = recent.findLastIndex(m => m === target || (target?.seq != null && m?.seq === target.seq));
    const before = (m, i) => human(m) && speakerId && speakerOf(m) === speakerId &&
        (m.seq != null && target?.seq != null ? m.seq < target.seq : i < index);
    const history = lastIncomingMsg ? [...recent.filter(before).slice(-3), lastIncomingMsg] : [];
    const recentHumanLines = history.map(m => String(m.plain || m.text || ''));
    const signature = JSON.stringify([
        triggerSeq || lastIncomingMsg?.seq, lastIncomingMsg?.messageId, speakerId, recentHumanLines,
    ]);
    return { lastIncomingMsg, speakerId, recentHumanLines, signature };
}
const BILI_INTENT_RE = /bilibili\.com|b23\.tv|bili2233\.cn|\bBV[0-9A-Za-z]{10}\b|\bav\d{4,}\b|B站|哔哩哔哩|看片|刷视频|UP主|弹幕/i;
const BILI_VIDEO_TARGET_RE = /bilibili\.com\/video\/|b23\.tv\/|bili2233\.cn\/|\bBV[0-9A-Za-z]{10}\b|\bav\d{4,}\b|哔哩哔哩/i;
const BILI_WATCH_REQUEST_RE = /(?:看(?:一?[下眼]|看|完|片|视频|这个|这[条个段])|帮我?看|总结|省(?:个|一?下)?流|帮省流|概括|剧透|速览|课代表|讲(?:了|的)?啥|什么内容|好(?:不好)?看|好笑|评价|锐评|点评|解析|分析|瞅一?[眼下]|品鉴|鉴赏|测评|听一?[下听]|怎么看|咋样|怎么样|啥意思|什么情况|发个?评论|说说|聊聊|点播)/i;
export const BILI_DIGEST_REQUEST_RE = /(?:省(?:个|一?下)?流|帮省流|总结|概括|课代表|剧透|速览|打包(?:成)?(?:聊天记录|合并转发|转发))/i;
const BILI_DIRECT_WAKE_REASON_RE = /^(?:at|mention|reply|name|keyword|direct|private|owner|poke|bili)/i;
export function hasExplicitBiliWatchIntent({ unreadMessages = [], recentMessages = [], wakeReason = '', isPrivate = false, isOwner = false, directedWake = false, selfNames = [], } = {}) {
    const reason = String(wakeReason || '').trim();
    if (/^bili/i.test(reason))
        return true;
    const unreadList = Array.isArray(unreadMessages) ? unreadMessages.filter((m) => m && !m.isSelf) : [];
    const recentList = recentHumanMessages(recentMessages, 3);
    const stripCardBlocks = (txt) => String(txt || '').replace(/\[(?:分享卡片|音乐分享|转发消息)[^\]]*\]/g, ' ');
    const unreadText = unreadList.map((m) => String(m.plain || m.text || '')).join('\n');
    const humanUnreadText = unreadList.map((m) => stripCardBlocks(m.plain || m.text || '')).join('\n');
    const combinedText = [...unreadList, ...recentList].map((m) => String(m.plain || m.text || '')).join('\n');
    const hasVideoLinkOrCard = BILI_VIDEO_TARGET_RE.test(combinedText);
    const hasWatchVerb = BILI_WATCH_REQUEST_RE.test(humanUnreadText);
    if (isPrivate || isOwner) {
        return hasVideoLinkOrCard || (BILI_INTENT_RE.test(unreadText) && hasWatchVerb);
    }
    const lowerHumanUnread = humanUnreadText.toLowerCase();
    const namesDirected = Array.isArray(selfNames) &&
        selfNames.some((raw) => {
            const n = String(raw || '')
                .trim()
                .toLowerCase();
            return n.length >= 2 && lowerHumanUnread.includes(n);
        });
    const directCallout = Boolean(directedWake) || BILI_DIRECT_WAKE_REASON_RE.test(reason) || /\[@[^\]]+\]/.test(humanUnreadText);
    const mentionsCat = directCallout || namesDirected || /猫猫|哈基米|基米/.test(humanUnreadText);
    if (!mentionsCat)
        return false;
    if (directCallout && hasVideoLinkOrCard)
        return true;
    if (hasVideoLinkOrCard && hasWatchVerb)
        return true;
    return BILI_INTENT_RE.test(combinedText) && hasWatchVerb;
}
export function hasExplicitBiliDigestIntent(opts = {}) {
    const unreadList = Array.isArray(opts.unreadMessages)
        ? opts.unreadMessages.filter((m) => m && !m.isSelf)
        : [];
    const recentList = recentHumanMessages(opts.recentMessages, 4);
    const effectiveOpts = unreadList.length === 0 && opts.allowRecentFallback === true && recentList.length > 0
        ? { ...opts, unreadMessages: recentList }
        : opts;
    if (!hasExplicitBiliWatchIntent(effectiveOpts))
        return false;
    const msgList = Array.isArray(effectiveOpts.unreadMessages)
        ? effectiveOpts.unreadMessages.filter((m) => m && !m.isSelf)
        : [];
    const stripCardBlocks = (txt) => String(txt || '').replace(/\[(?:分享卡片|音乐分享|转发消息)[^\]]*\]/g, ' ');
    const humanUnreadText = msgList.map((m) => stripCardBlocks(m.plain || m.text || '')).join('\n');
    return BILI_DIGEST_REQUEST_RE.test(humanUnreadText);
}
const LOCAL_VIDEO_PLACEHOLDER_RE = /\[(?:视频|短视频)(?:\s|\]|:|：|\|)/i;
function messageContainsLocalVideo(m) {
    if (!m || typeof m !== 'object' || m.isSelf)
        return false;
    if (Array.isArray(m.media) && m.media.some((x) => x && x.kind === 'video'))
        return true;
    const txt = String(m.plain || m.text || '');
    return LOCAL_VIDEO_PLACEHOLDER_RE.test(txt);
}
/**
 * 判断本轮未读或近 3 条消息中是否存在本地视频（QQ/微信短视频消息）。
 */
export function hasLocalVideoInMessages(unreadMessages = [], recentMessages = []) {
    const unreadList = Array.isArray(unreadMessages) ? unreadMessages.filter((m) => m && !m.isSelf) : [];
    const recentList = recentHumanMessages(recentMessages, 3);
    return [...unreadList, ...recentList].some(messageContainsLocalVideo);
}
/**
 * 判断本轮是否存在明确的本地视频观看指向性意图（与 B 站看片门控保持完全一致）。
 */
export function hasExplicitLocalVideoWatchIntent({ unreadMessages = [], recentMessages = [], wakeReason = '', isPrivate = false, isOwner = false, directedWake = false, selfNames = [], } = {}) {
    const unreadList = Array.isArray(unreadMessages) ? unreadMessages.filter((m) => m && !m.isSelf) : [];
    const recentList = recentHumanMessages(recentMessages, 3);
    const hasLocalVideo = [...unreadList, ...recentList].some(messageContainsLocalVideo);
    if (!hasLocalVideo)
        return false;
    if (isPrivate || isOwner)
        return true;
    const reason = String(wakeReason || '').trim();
    const stripCardBlocks = (txt) => String(txt || '').replace(/\[(?:分享卡片|音乐分享|转发消息|视频|短视频)[^\]]*\]/g, ' ');
    const humanUnreadText = unreadList.map((m) => stripCardBlocks(m.plain || m.text || '')).join('\n');
    const hasWatchVerb = BILI_WATCH_REQUEST_RE.test(humanUnreadText);
    const lowerHumanUnread = humanUnreadText.toLowerCase();
    const namesDirected = Array.isArray(selfNames) &&
        selfNames.some((raw) => {
            const n = String(raw || '')
                .trim()
                .toLowerCase();
            return n.length >= 2 && lowerHumanUnread.includes(n);
        });
    const directCallout = Boolean(directedWake) || BILI_DIRECT_WAKE_REASON_RE.test(reason) || /\[@[^\]]+\]/.test(humanUnreadText);
    const mentionsCat = directCallout || namesDirected || /猫猫|哈基米|基米/.test(humanUnreadText);
    if (!mentionsCat)
        return false;
    if (directCallout)
        return true;
    return hasWatchVerb;
}
export function buildLocalVideoTurnPromptLine({ unreadMessages = [], recentMessages = [], wakeReason = '', key = '', isPrivate = false, isOwner = false, directedWake = false, selfNames = [], getImagesEnabled = true, cliBound = false, agentToken = '', } = {}) {
    if (!getImagesEnabled || !hasLocalVideoInMessages(unreadMessages, recentMessages))
        return '';
    const explicitWatch = hasExplicitLocalVideoWatchIntent({
        unreadMessages,
        recentMessages,
        wakeReason,
        isPrivate,
        isOwner,
        directedWake,
        selfNames,
    });
    if (!explicitWatch) {
        return '【本地视频克制】本轮群内出现了群友发送的本地视频，但群友并未明确 @ 你或要求你看视频：**严禁主动调用 `qq_get_message_video` 拉取或用 `read_file` 看视频**，也不要强行抢答评片；随口搭话或直接潜水即可。\n\n';
    }
    const tokArg = cliBound ? '' : `, token="${agentToken}"`;
    return `【看本地视频（已确认明确指向意图）】对方已明确让你看本轮本地视频：先调用 \`qq_get_message_video(key="${key}", messageId="对应消息ID"${tokArg})\` 落盘受控本地视频（群友 10 分钟内完整看、超长自动拼头尾各 5 分钟，主人 30 分钟内完整看、超长自动拼头尾各 15 分钟；原片 ≤14MB 零转码直存，超限自动压至 ≤14MB）；若返回 \`filePath\` 则立即调 \`read_file(Path=filePath)\` 原生看画面听声音，看完后顺手调 \`qq_get_message_video(key="${key}", messageId="对应消息ID", saveNote="关键画面/台词/梗点与观感"${tokArg})\` 写入 3 天看片笔记再自然发表评论（本地视频仅缓存 1 天，3 天内再次聊到命中 \`alreadyWatched=true\` 时直接用看片笔记回复，切勿重复观看消耗 token）。\n\n`;
}
const IMAGE_GEN_INTENT_RE = /(?:来|发|做|制作|生成|整|搞|出|绘制|画)一?[张幅个套]?[\u4e00-\u9fff]{0,6}(?:表格图|信息图|汇总图|榜单图|对比图|统计图|流程图|导图|脑图|示意图|架构图|效果图|配图|图表|长图|卡片)|(?:这张图|上一张图|刚才的图).{0,16}重新(?:搞|弄|做|画|出|生成)|\[引用[^\]]*\[图片\d*\][^\n]{0,40}?(?:重新|重)(?:搞|弄|做|画|出|生成)|再来一[张幅](?:图|画|表格图)?|制图|做图|出图|重画|再出一张|(?<![动插漫])画(?:一?[张幅个套篇部组下点只]\s*(?:(?:四格|多格|条漫|连环画)?(?:漫画|插画)|四格|条漫|图|画|表情包?|海报|梗图)?|图|画(?!面|风|质)|你|自己|本人|自画像|头像|猫猫|小猫|猫咪|哈基米|基米|立绘|壁纸|表情|(?:四格|多格|条漫|连环画)?(?:漫画|插画)|四格|条漫|海报|梗图)|绘制(?:一?[张幅个套篇部组]\s*)?(?:图|图片|画|(?:四格|多格|条漫|连环画)?(?:漫画|插画)|四格|海报|立绘|头像|表情包?)|(?:把|将)[^\n]{1,40}?(?:画成|绘成|做成(?:表情包|梗图|四格|漫画|海报))|(?:把|给)(?:你自己|自己|你|本人|猫猫|哈基米|基米)画|给我画(?:一?[张幅个套篇部组下点只]|图|画|你|自己|头像|自拍|照片|猫|哈基米|四格|漫画|插画)|生(?:图|成一?[张幅个套]?(?:图|图片|画|四格|漫画|插画)|一?[张幅个](?:图|画))|(?:来|发|拍|整|搞|出)一?[张幅个套](?:图|画|照|照片|自拍|写真|立绘|合照|四格|漫画|插画)|改图|二创|重绘|换装|自拍|自画像|看看你|发张照|发个照|拍张照|拍个照|穿搭|照片|写真|codex|generate_image/i;
const IMAGE_DELIVERY_INTENT_RE = /图图呢|(?:请|帮我|麻烦|快|赶紧)?(?:发|补发|重发|发一下|发出来)(?:刚才|刚刚|上面|之前|那张)?(?:生成|画好?|做好?)?的?(?:图|图片|成图|画)|(?:把|将)(?:刚才|刚刚|上面|之前)(?:生成|画好?|做好?|那张)?的?(?:图|图片|成图|画|四格|漫画|插画)发(?:出来|一下|来看看|群里|过来)?|(?:刚才|刚刚)(?:生成|画好?|画)的(?:图|图片|画|漫画)呢/i;
export const COMPOSE_MUSIC_INTENT_RE = /(?:编曲|作曲|写(?:一)?首(?:曲|歌|BGM|旋律|钢琴|音乐)|编(?:一)?首|弹(?:一)?首|作(?:一)?首(?:曲|歌)|配乐|伴奏|八音盒|和弦|\bmidi\b|\blofi\b|hakimi_score|fluidsynth)/i;
const TRPG_INTENT_RE = /(?:^|\s)[.。](?:r[a-z0-9]*|sc|st|en|ti|li|pc|sn|ds|ss|ww|dx|rsr|draw|log|init|find|team|buff|cast|longrest|shortrest|set(?:coc|copy)?|长休|短休|法术位|施法)\b|骰子|骰娘|跑团|检定|暗骰|先攻|人物卡|角色卡|车卡|牌堆|抽牌|法术位|\b(?:COC|DND|KP|DM|SAN|d20|d100)\b|投个骰/i;
const VOICE_INTENT_RE = /(?<!(?:别|不要|不用|不许|禁止)用?)(?:(?:(?:发|来|录|给|说|讲|回)(?:给我)?一?[个条句段声]?|(?:整|搞)(?:给我(?:一?[个条句段声])?|一[个条句段声]|[条句段声]|个(?=语音(?:条|听听|来听|呗|吧|呀|嘛|哈|啊|$|[，。！？~]))))语音(?!模块|功能|引擎|配置|设置|开关|识别|转文字|权限)|用语音(?:说|讲|回|聊|念|读|发)?|语音(?:条(?!合成|功能|模块|配置|设置|开关)|回复?|回我|说|讲|聊(?!天)|念|读)|说一?句话|讲一?句|念(?:一?[下句段]|出来|给我听)|读(?:出来|给我听)|朗读|听(?:一?听)?你(?:的)?(?:声音|说话)|开口说)/i;
const POKE_INTENT_RE = /(?:拍|戳)(?:一?(?:拍|戳|下)|拍|戳|我|你|他|她|它|群主|管理员|一下|回去?)|被(?:拍|戳)|回(?:拍|戳)|摸摸?头|摸摸|揉揉?头|揉揉|蹭蹭|\[拍一拍\]|\bpoke\b/i;
const STICKER_OP_INTENT_RE = /偷图|收(?:下|藏)?这(?:张|个)?表情|存表情|表情备注/i;
const REACTION_RECALL_INTENT_RE = /撤回|删掉刚才|贴个?表情|点个?赞/i;
const FORWARD_INTENT_RE = /合并转发|打包转发|长文整理/i;
const QZONE_INTENT_RE = /QQ空间|发(?:个|条|篇)?(?:空间|说说|动态)|看(?:看|一下)?(?:空间|说说)|空间说说|点赞说说|评论说说|删(?:除|掉)?说说|\bqzone\b/i;
const SOCIAL_EXTERNAL_VIDEO_URL_RE = /https?:\/\/(?:[\w-]+\.)?(?:weibo\.com|weibo\.cn|t\.cn|sinaurl\.cn|xiaohongshu\.com|xhslink\.com|douyin\.com|iesdouyin\.com|x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/[^\s"'<>]+/i;
const VIDEO_EXTRACT_VERB_RE = /(?:提取|解析|扒|搬|转出|转发|下载)(?:一下|下|这个|这条|上面|那条)?视频|(?:把|将)[^\n]{0,28}?(?:视频|链接|微博|小红书|抖音)[^\n]{0,16}?(?:提取|扒|搬|发到?群里?|发出来|转出来)|打不开[^\n]{0,18}?(?:视频|微博|链接)|(?:视频|微博)[^\n]{0,14}?打不开/i;
function hasDynamicRoleDrawIntent(corpus, selfNames = []) {
    if (!corpus || !Array.isArray(selfNames) || selfNames.length === 0)
        return false;
    const lower = String(corpus).toLowerCase();
    if (!lower.includes('画'))
        return false;
    for (const raw of selfNames) {
        const name = String(raw || '')
            .trim()
            .toLowerCase();
        if (name.length < 2)
            continue;
        if (lower.includes(`画${name}`) ||
            lower.includes(`画个${name}`) ||
            lower.includes(`画一下${name}`) ||
            lower.includes(`把${name}画`)) {
            return true;
        }
    }
    return false;
}
/**
 * `<0.2ms` 确定性前置意图嗅探器（按需懒加载重型工具说明书 + 驱动群聊动态只读 MCP 最小权限放行）：
 */
function recentHumanMessages(messages, limit) {
    const recent = [];
    if (!Array.isArray(messages))
        return recent;
    for (let i = messages.length - 1; i >= 0 && recent.length < limit; i--) {
        const item = messages[i];
        if (item && !item.isSelf)
            recent.push(item);
    }
    return recent.reverse();
}
export function sniffWakePromptIntents({ unreadMessages = [], recentMessages = [], wakeReason = '', contextQuery = '', selfNames = [], isPrivate = false, isOwner = false, directedWake = false, lazyEnabled = true, } = {}) {
    const reason = String(wakeReason || '').trim();
    const isBootstrap = reason === 'bootstrap';
    const { currentToolParts, recentToolParts, corpus, imageIntentCorpus, imageGenUserIds, imageDeliveryUserIds, } = collectIntentText(unreadMessages, recentMessages, selfNames, contextQuery);
    const needsBili = /^bili/i.test(reason) || BILI_INTENT_RE.test(corpus);
    const scope = {
        unreadMessages,
        recentMessages,
        wakeReason: reason,
        isPrivate,
        isOwner,
        directedWake,
        selfNames,
    };
    const needsBiliDigest = Boolean(needsBili && hasExplicitBiliDigestIntent(scope));
    const needsVideoExtract = SOCIAL_EXTERNAL_VIDEO_URL_RE.test(corpus) || VIDEO_EXTRACT_VERB_RE.test(corpus);
    const needsImageGen = isBootstrap ||
        IMAGE_GEN_INTENT_RE.test(imageIntentCorpus) ||
        hasDynamicRoleDrawIntent(imageIntentCorpus, selfNames);
    const needsImageDelivery = isBootstrap || IMAGE_DELIVERY_INTENT_RE.test(imageIntentCorpus);
    const needsCompose = COMPOSE_MUSIC_INTENT_RE.test(corpus);
    const { needsSongTools, needsReminder, needsOwnerControl } = sniffOptionalChatToolIntents(currentToolParts.join('\n') || (recentToolParts.length === 0 ? contextQuery : ''), { recentText: recentToolParts.slice(-3).join('\n'), wakeReason: reason });
    const needsMusic = /^ncm/i.test(reason) || needsCompose || needsSongTools;
    const needsTrpg = /trpg/i.test(reason) || TRPG_INTENT_RE.test(corpus);
    const needsVoice = VOICE_INTENT_RE.test(corpus);
    const needsPoke = /^poke\b/i.test(reason) || POKE_INTENT_RE.test(corpus);
    const needsStickerOp = STICKER_OP_INTENT_RE.test(corpus);
    const needsReactionOrRecall = REACTION_RECALL_INTENT_RE.test(corpus);
    const needsForward = FORWARD_INTENT_RE.test(corpus);
    const needsQzone = /^qzone/i.test(reason) || QZONE_INTENT_RE.test(corpus);
    const suspectedMeme = !isBootstrap &&
        !needsImageGen &&
        !needsImageDelivery &&
        !needsVideoExtract &&
        !needsCompose &&
        !needsTrpg &&
        !needsReminder &&
        !needsQzone
        ? detectSuspectedMeme(scope)
        : { suspected: false, category: '', candidate: '', abbrevHint: '', entityHint: '', plan: null };
    const needsMemeCheck = Boolean(suspectedMeme.suspected);
    if (!lazyEnabled) {
        return {
            lazyActive: false,
            needsBili: true,
            needsBiliDigest,
            needsVideoExtract: true,
            needsImageGen: true,
            needsImageDelivery: true,
            imageGenUserIds,
            imageDeliveryUserIds,
            needsMusic,
            needsSongTools,
            needsCompose: true,
            needsReminder,
            needsOwnerControl,
            needsTrpg: true,
            needsVoice: true,
            needsPoke: true,
            needsStickerOp: true,
            needsReactionOrRecall: true,
            needsForward: true,
            needsQzone: true,
            needsMemeCheck,
            suspectedMeme,
            hasSpecialWriteIntent: true,
            compactLazyHint: '',
        };
    }
    const omittedLabels = [];
    if (!needsBili)
        omittedLabels.push('看B站(bili_read_video)');
    if (!needsImageGen && !needsImageDelivery)
        omittedLabels.push('AI画图(generate_image/qq_send_generated_image)');
    if (!needsMusic)
        omittedLabels.push('听歌点歌(music_listen/qq_share_music)');
    if (!needsReminder)
        omittedLabels.push('定时闹钟(qq_reminder_add)');
    if (!needsVoice)
        omittedLabels.push('发语音(qq_speak)');
    const compactLazyHint = omittedLabels.length > 0
        ? `【按需扩展工具】本轮未检出重型媒体意图，已折叠说明省流；若需要翻查旧账或群友记忆，可直接输出 \`<lookup type="memory|history|wiki|slang" query="关键词"/>\` 由宿主零工具代查。\n\n`
        : '';
    return {
        lazyActive: true,
        needsBili,
        needsBiliDigest,
        needsVideoExtract,
        needsImageGen,
        needsImageDelivery,
        imageGenUserIds,
        imageDeliveryUserIds,
        needsMusic,
        needsSongTools,
        needsCompose,
        needsReminder,
        needsOwnerControl,
        needsTrpg,
        needsVoice,
        needsPoke,
        needsStickerOp,
        needsReactionOrRecall,
        needsForward,
        needsQzone,
        needsMemeCheck,
        suspectedMeme,
        hasSpecialWriteIntent: Boolean(needsImageGen ||
            needsImageDelivery ||
            needsVideoExtract ||
            needsMusic ||
            needsReminder ||
            needsTrpg ||
            needsVoice ||
            needsPoke ||
            needsStickerOp ||
            needsReactionOrRecall ||
            needsForward ||
            needsQzone),
        compactLazyHint,
    };
}
export function syncWakeImageTaskLease({ key = '', intentSniff = null, imagegenAllowed = true, conversationId = '', triggerUserId = '', now = Date.now(), } = {}) {
    if (!key || !imagegenAllowed || !intentSniff?.needsImageGen)
        return null;
    const reqIds = Array.isArray(intentSniff.imageGenUserIds) && intentSniff.imageGenUserIds.length > 0
        ? intentSniff.imageGenUserIds
        : triggerUserId
            ? [String(triggerUserId).trim()]
            : [];
    return authorizeGeneratedImageTask({
        key,
        requesterUserIds: reqIds,
        conversationId,
        now,
    });
}
/**
 * 零 LLM 依赖的本地高密度对话接力状态摘要兜底生成器（耗时 <0.5ms，严格 <= 280 字）：
 */
function collectIntentText(unreadMessages, recentMessages, selfNames, contextQuery) {
    const parts = [String(contextQuery || '')];
    const currentToolParts = [];
    const recentToolParts = [];
    const imageGenUserIds = [];
    const imageDeliveryUserIds = [];
    for (const m of (Array.isArray(unreadMessages) ? unreadMessages : []).slice(-12)) {
        if (!m)
            continue;
        parts.push(String(m.text || m.plain || ''));
        if (!m.isSelf) {
            const plainOrText = String(m.plain || m.text || '');
            currentToolParts.push(plainOrText);
            const uid = String(m.userId ?? m.senderId ?? '').trim();
            if (uid &&
                (IMAGE_GEN_INTENT_RE.test(plainOrText) || hasDynamicRoleDrawIntent(plainOrText, selfNames)) &&
                !imageGenUserIds.includes(uid)) {
                imageGenUserIds.push(uid);
            }
            if (uid && IMAGE_DELIVERY_INTENT_RE.test(plainOrText) && !imageDeliveryUserIds.includes(uid)) {
                imageDeliveryUserIds.push(uid);
            }
        }
    }
    for (const m of (Array.isArray(recentMessages) ? recentMessages : []).slice(-4)) {
        if (!m || m.isSelf)
            continue;
        parts.push(String(m.text || m.plain || ''));
        recentToolParts.push(String(m.plain || m.text || ''));
    }
    const corpus = parts.join('\n');
    const imageIntentCorpus = currentToolParts.length > 0 ? currentToolParts.join('\n') : corpus;
    return {
        currentToolParts,
        recentToolParts,
        corpus,
        imageIntentCorpus,
        imageGenUserIds,
        imageDeliveryUserIds,
    };
}
