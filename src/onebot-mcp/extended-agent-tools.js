import { extractedVideoFields, biliDigestFields, webImageFields, generatedImageFields, forwardMessageFields, } from '../qq-model-view.js';
import { groupAdminFields, qzoneFields, proactiveControlFields, } from '../sensitive.js';
// OneBot 安全网关扩展工具子模块：网图/生图/合并转发、日程提醒/主动关怀、网易云一起听与群管/QQ空间 (src/onebot-mcp/extended-agent-tools.js)
import { z } from 'zod';
// Keep discovery synchronous. Optional services load on the first tool call.
const loadMedia = () => import('../v5/onebot-media.js');
const loadSharedMemory = () => import('../v5/onebot-shared-memory.js');
const loadSchedule = () => import('../v5/onebot-schedule.js');
const loadNcm = () => import('../v5/onebot-ncm.js');
import { readForwardMessage } from '../qq-model-view.js';
export function registerScheduleNcmAndAdminTools({ server, cfg, agentApi, desktopOwnerHeaders = () => ({}), serializeModelData, RAW_SELF_KEY_ENV, SELF_KEY, SELF_KEY_DENIAL, canonicalKey, resolveBoundKey, isOwnerChatSelfKeyForMcp, detectDefaultGroupAdminActive, }) {
    registerScheduledTools({
        server,
        cfg,
        agentApi,
        desktopOwnerHeaders,
        serializeModelData,
        resolveBoundKey,
        canonicalKey,
    });
    server.tool('qq_group_admin', '执行受限 QQ 群管动作（禁言 mute / 解除禁言 unmute / 踢出群聊 kick / 修改群名片 set_card）。仅在管理员于控制台「22 项细粒度动作权限表」中显式开启对应高危开关时物理注册，服务端强制校验当前会话令牌、单群作用域以及主人/机器人自身防误伤保护。', groupAdminFields(z), async (args) => (await loadMedia()).qqGroupAdmin(args, { agentApi, serializeModelData, RAW_SELF_KEY_ENV, SELF_KEY, SELF_KEY_DENIAL, isOwnerChatSelfKeyForMcp, detectDefaultGroupAdminActive }));
    registerQzone(server, agentApi, desktopOwnerHeaders, serializeModelData);
}
function registerQzone(server, agentApi, desktopOwnerHeaders, serializeModelData) {
    server.tool('qq_qzone', 'QQ 空间（Qzone）说说发布、动态读取与互动单聚合工具（仅当控制台开启 QQ 空间物理热插拔总开关且动作权限矩阵放行 postQzone 时可用；严禁在公开说说中写入任何私聊隐私内容）。', qzoneFields(z), async ({ action, content, imagePaths, tid, targetUin, count, token = '' }) => {
        try {
            const tok = String(token || '').trim();
            const data = await agentApi('/api/qzone/agent/action', {
                method: 'POST',
                headers: tok ? { 'x-agent-token': tok } : desktopOwnerHeaders(),
                body: JSON.stringify({
                    action,
                    ...(content !== undefined ? { content } : {}),
                    ...(Array.isArray(imagePaths) ? { imagePaths } : {}),
                    ...(tid !== undefined ? { tid } : {}),
                    ...(targetUin !== undefined ? { targetUin } : {}),
                    ...(count !== undefined ? { count } : {}),
                }),
                timeoutMs: 30000,
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return {
                content: [{ type: 'text', text: `QQ 空间操作失败：${error?.message ?? error}` }],
                isError: true,
            };
        }
    });
}
export function registerAffection({ server, agentApi, serializeModelData }) {
    // prettier-ignore
    server.tool('qq_adjust_affection', '独立调整指定会话目标成员的六级好感度（-20~100：不喜/正常/熟悉/亲近/亲密/思慕）。平时若发文字回复，优先直接在 qq_send_message 中顺带传 affectionDelta 一步完成；仅在不回文字直接潜水扣分、只发表情包/拍一拍或需对多位群友分别评估时调用本工具。后端自带高好感阻尼防崩与条目锁定保护。', {
        key: z.string().describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        delta: z.number().min(-10).max(10).describe('好感度变动值（推荐 -8 ~ +6，支持 0.5 步进）'),
        trustDelta: z.number().min(-10).max(10).optional().describe('可选：信任度变动（-5 ~ +5；护短守信/靠谱倾诉可传 +0.5~+3，不传时按好感变化自动联动）'),
        intimacyDelta: z.number().min(-10).max(10).optional().describe('可选：亲密度变动（-5 ~ +5；不传时按好感变化自动联动）'),
        reason: z.string().min(1).max(100).describe('好感度变动简短原因（如“真诚帮忙解答”“无礼刷屏挑衅”“熟人玩梗斗嘴”）'),
        target: z.string().max(48).optional().describe('群聊强烈推荐必传：目标群友昵称或 QQ 号，防止多人发言时加错对象（私聊无需传）'),
        isFriendlyBanter: z.boolean().optional().describe('是否为熟人之间的善意玩梗/日常斗嘴（true 时触发斗嘴免伤保护）'),
        emotionTag: z.string().max(32).optional().describe('可选：情绪烙印标签'),
        emotionLabel: z.string().max(40).optional().describe('可选：短时情绪烙印描述'),
        milestone: z.string().max(60).optional().describe('可选：关系里程碑事件简述'),
    }, async ({ key, token, delta, trustDelta, intimacyDelta, reason, target, isFriendlyBanter, emotionTag, emotionLabel, milestone }) => {
        try {
            const data = await agentApi('/api/socialV2/affection-adjust', {
                method: 'POST',
                body: JSON.stringify({
                    key,
                    delta,
                    ...(trustDelta !== undefined ? { trustDelta } : {}),
                    ...(intimacyDelta !== undefined ? { intimacyDelta } : {}),
                    reason: String(reason || '').trim(),
                    ...(target ? { target: String(target).trim() } : {}),
                    isFriendlyBanter: Boolean(isFriendlyBanter),
                    ...(emotionTag ? { emotionTag: String(emotionTag).trim() } : {}),
                    ...(emotionLabel ? { emotionLabel: String(emotionLabel).trim() } : {}),
                    ...(milestone ? { milestone: String(milestone).trim() } : {}),
                }),
                headers: { 'x-agent-token': token },
                timeoutMs: 15000,
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return { content: [{ type: 'text', text: `调整好感度失败：${error?.message ?? error}` }], isError: true };
        }
    });
}
export function registerVideoReader({ server, agentApi }) {
    // prettier-ignore
    server.tool('qq_get_message_video', '获取指定 QQ/微信消息中的本地视频（只读）。注意：群聊中仅当收到群友明确指向性意图（@你、点名或明确请你帮忙看/总结/评价）或主人点播时才调用观看，群友随手互发视频时切勿主动调用。默认 mode="native" 按分级时长落盘本地视频供 read_file 原生观看（群友点播 10 分钟内完整直看、超长自动拼接头尾各 5 分钟；主人点播 30 分钟内完整直看、超长自动拼接头尾各 15 分钟；原片 ≤14MB 零转码直存，超限保留完整时长平滑压缩至 ≤14MB，失败自动降级九宫格）。本地视频缓存 1 天自动清理，看片笔记与已看去重记录缓存 3 天：首次看完后请传 saveNote="..." 保存 3 天看片笔记，3 天内再次聊到（即使转发到别处）会直接返回 watchNote 笔记，不再重复观看消耗 token（仅当明确要求重看画面细节时传 forceRewatch=true）。', {
        key: z.string().describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        messageId: z.union([z.number(), z.string()]).describe('要查看的视频消息 id（或二代本地 seq）'),
        token: z.string().optional().describe('二代会话令牌（reserved2 下必填）'),
        mode: z.enum(['native', 'grid']).optional().describe('native=返回受控 mp4 路径供 read_file 原生读取（默认，本地视频缓存1天、看片笔记缓存3天）；grid=返回 3×3 抽帧拼图'),
        forceRewatch: z.boolean().optional().describe('可选：默认 false（3天内已看过直接复用看片笔记，不重复观看）；仅当对方明确要求重看画面细节时传 true（1天内免拉流复用本地缓存）'),
        saveNote: z.string().max(2400).optional().describe('可选：首次原生看完视频后传入此参数保存 3 天看片笔记（记录画面细节、关键台词、梗点与观感；传入时仅写入笔记缓存，不会重新拉取或观看视频）'),
        videoKey: z.string().optional().describe('可选：保存看片笔记时可传入首次观看返回的 videoKey（通常省略即可自动按 key + messageId 匹配）'),
    }, async ({ key, messageId, token, mode, forceRewatch = false, saveNote = '', videoKey = '' }) => {
        try {
            const videoMessageId = String(messageId);
            const noteText = String(saveNote || '').trim();
            if (noteText) {
                const saved = await agentApi('/api/images/video-note', {
                    method: 'POST',
                    body: JSON.stringify({
                        key,
                        messageId: videoMessageId,
                        ...(videoKey ? { videoKey: String(videoKey).trim() } : {}),
                        note: noteText,
                    }),
                    headers: token ? { 'x-agent-token': token } : {},
                    timeoutMs: 20000,
                });
                return {
                    content: [{
                            type: 'text',
                            text: `[3天看片笔记已保存] ${saved?.videoKey || messageId}（笔记缓存至 ${saved?.noteExpiresAt || '3天后'}；本地视频文件会在 1 天后自动清理省空间，3 天内再次聊到该视频将直接复用此看片笔记，不再重复观看消耗 token）`,
                        }],
                };
            }
            const q = new URLSearchParams({
                key,
                messageId: videoMessageId,
                mode: mode || 'native',
                ...(forceRewatch ? { forceRewatch: '1' } : {}),
            });
            const data = await agentApi(`/api/images/video?${q.toString()}`, {
                headers: token ? { 'x-agent-token': token } : {},
                timeoutMs: 240000,
            });
            const videos = Array.isArray(data?.videos) ? data.videos : [];
            if (!videos.length) {
                return { content: [{ type: 'text', text: `消息 ${messageId} 没有可读取的视频：${data?.note || '未找到'}` }] };
            }
            const content = [];
            const notes = [];
            for (const v of videos) {
                if (v?.ok && v.mode === 'grid' && v.data && v.mimeType) {
                    const fb = v.fallbackReason ? `（原生降级：${v.fallbackReason}）` : '';
                    notes.push(`[视频${v.index} 九宫格画面 (${Math.round((v.bytes || 0) / 1024)}KB)${fb}]`);
                    content.push({ type: 'image', mimeType: v.mimeType, data: v.data });
                }
                else if (v?.ok && v.filePath) {
                    const kb = Math.round((Number(v.bytes) || 0) / 1024);
                    const clipHint = v.clipMode === 'head-tail-15m'
                        ? '，已自动拼接头尾各15分钟'
                        : v.clipMode === 'head-tail-5m'
                            ? '，已自动拼接头尾各5分钟'
                            : '';
                    const cacheHint = v.cached ? '，命中1天本地视频缓存免拉流' : '，本地视频缓存1天';
                    const keyArg = v.videoKey ? `, videoKey=${JSON.stringify(v.videoKey)}` : '';
                    notes.push(`[本地视频${v.index} 已就绪 (${v.mimeType || 'video/mp4'}, ${kb}KB${clipHint}${cacheHint})] 请立即调用 read_file(Path=${JSON.stringify(v.filePath)}) 原生观看画面与声音；看完后请顺手调用 qq_get_message_video(key=${JSON.stringify(key)}, messageId=${JSON.stringify(videoMessageId)}${keyArg}, saveNote="简明看片笔记：关键画面/台词/梗点/观感", token=...) 将看片笔记缓存 3 天（3天内再次聊到可直接复用笔记，不再重复观看消耗 token）。`);
                }
                else if (v?.ok && v.alreadyWatched && !v.filePath) {
                    const noteLine = v.watchNote
                        ? `\n【3天看片笔记】${v.watchNote}`
                        : '';
                    notes.push(`[本地视频${v.index} 命中3天看片缓存（已看过 ${v.watchCount || 1} 次，免重看省 token；仅当对方明确要求重看细节时传 forceRewatch=true）]${noteLine}`);
                }
                else {
                    notes.push(`[视频${v.index} 获取失败：${v?.error || '未知原因'}]`);
                }
            }
            content.unshift({ type: 'text', text: notes.join('\n') });
            return { content };
        }
        catch (error) {
            return { content: [{ type: 'text', text: `获取视频失败：${error?.message ?? error}` }], isError: true };
        }
    });
}
export function registerAudioReader({ server, agentApi }) {
    // prettier-ignore
    server.tool('qq_get_message_audio', '获取指定 QQ 消息中的语音或音频文件。会同时尝试返回 QQ 语音转文字（若有）及经压缩落盘的受控音频 filePath；当需要听出唱歌、语气情绪、BGM 或原声细节（或网关无转写）时，直接调用内置 read_file(Path=filePath) 原生收听音频。', {
        key: z.string().describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        messageId: z.union([z.number(), z.string()]).describe('要收听的语音/音频消息 id（或二代本地 seq）'),
        token: z.string().optional().describe('二代会话令牌（reserved2 下必填）'),
    }, async ({ key, messageId, token }) => {
        try {
            const q = new URLSearchParams({ key, messageId: String(messageId) });
            const data = await agentApi(`/api/images/audio?${q.toString()}`, {
                headers: token ? { 'x-agent-token': token } : {},
                timeoutMs: 120000,
            });
            const audios = Array.isArray(data?.audios) ? data.audios : [];
            const lines = [];
            if (data?.transcript)
                lines.push(`【QQ 语音转文字】${data.transcript}`);
            if (!audios.length) {
                lines.push(`消息 ${messageId} 没有可读取的音频文件：${data?.note || '未找到'}`);
                return { content: [{ type: 'text', text: lines.join('\n') }] };
            }
            for (const a of audios) {
                if (a?.ok && a.filePath) {
                    lines.push(`[音频${a.index} 已就绪 (${a.mimeType}, ${Math.round((a.bytes || 0) / 1024)}KB)] 如需听原声/唱歌/语气，请直接调用 read_file(Path=${JSON.stringify(a.filePath)})。`);
                }
                else {
                    lines.push(`[音频${a.index} 获取失败：${a?.error || '未知原因'}]`);
                }
            }
            return { content: [{ type: 'text', text: lines.join('\n') }] };
        }
        catch (error) {
            return { content: [{ type: 'text', text: `获取音频失败：${error?.message ?? error}` }], isError: true };
        }
    });
}
export function registerStickerList({ cfg, server, agentApi, serializeModelData }) {
    // ── 表情包体系工具（二代仿真模式） ─────────────────────────────────────────
    if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.listStickers !== false) {
        // prettier-ignore
        server.tool('qq_list_stickers', '查看可用表情包列表（开箱内置 206 张贴图：Gemini猫娘 54 张 + 哈基米 64 张 + Gemini Flash 配字表情 88 张，并自动合并 QQ 账号收藏表情）：返回精简字段（id、pack、desc、localNote、tags、usage）及各分组数量 packs，避免响应过长被宿主截断。可通过 query 按情绪/场景/角色搜索，或传 pack 按分组筛选（如 qq / gemini-neko / hakimi / gemini-flash / collected / custom）；直接将返回的 id传给 qq_send_sticker 即可发出。无备注的 QQ 收藏表情可先调用 qq_get_sticker_image 看图理解，再用 qq_sticker_note 记下含义。', {
            key: z.string().describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
            token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
            query: z.string().optional().describe('可选搜索词，按情绪/场景/备注/标签过滤（如 开心 / 无语 / 震惊 / 猫娘 / 哈基米）'),
            pack: z.string().optional().describe('可选分组筛选，如 qq / gemini-neko / hakimi / gemini-flash / collected / custom'),
            count: z.number().optional().describe('最多返回条数，默认 20（带搜索词时 15），单次最多 40（精简防截断）'),
            limit: z.number().optional().describe('count 的兼容别名，最多返回条数'),
            refresh: z.boolean().optional().describe('是否强制从 QQ 重新同步收藏表情，默认 false（走缓存）')
        }, async ({ key, token, query, pack, count, limit, refresh }) => {
            try {
                const effectiveCount = count ?? limit ?? (query ? 15 : 20);
                const data = await agentApi('/api/socialV2/sticker-list', {
                    method: 'POST',
                    headers: { 'x-agent-token': token },
                    body: JSON.stringify({
                        key,
                        query: query ? String(query) : '',
                        pack: pack ? String(pack).trim() : '',
                        count: effectiveCount,
                        compact: true,
                        refresh: refresh === true,
                        token
                    })
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return { content: [{ type: 'text', text: `获取表情列表失败：${error?.message ?? error}` }], isError: true };
            }
        });
    }
} // ── 工具开关必须在**注册期**生效，而不是只在校验期 ──────────────────────────
//
// 为什么：每个工具的描述 + 参数 schema 都会随 system prompt 在**每一次**请求里重发
// （实测 41 个工具约 8.8k token）。只在校验时 403 的话，被关掉的工具依然占着上下文、
// 依然会让模型看见并调用它（然后拿到一个错误），等于「关了个寂寞」。
//
// 这里用一个注册过滤器统一处理：开关关闭 ⇒ 该工具根本不注册 ⇒ 既省 token 又不给模型误调的机会。
// DSH 在启动时读取工具清单，所以关掉/打开后需要重启 DSH 才会刷新（控制台面板已注明）。
//
// 只列**各模式共用的工具不在其中**：qq_send_group_message / qq_send_private_message / qq_reply
// 同时服务 chat / reserved / closed-agent 模式，用 v2 的开关去决定它们是否注册会误伤其它模式，
// 所以这三个仍然只在调用时由桥接校验。
export const TOOL_CONFIG_FLAGS = {
    qq_get_prompt: 'getPrompt',
    qq_get_unread_messages: 'getUnread',
    qq_get_recent_messages: 'getRecent',
    qq_social_state: 'socialState',
    qq_mark_read: 'markRead',
    qq_set_wake_config: 'setWakeConfig',
    qq_send_burst: 'sendBurst',
    qq_send_message: 'sendMessage',
    qq_wait_for_messages: 'waitMessages',
    qq_report_feedback: 'feedback',
    qq_get_my_recent_messages: 'getMyRecent',
    qq_get_message_detail: 'getMessageDetail',
    qq_get_active_members: 'getActiveMembers',
    qq_get_group_members: 'getGroupMembers',
    qq_memory_append: 'memory',
    qq_memory_query: 'memory',
    qq_memory_remove: 'memory',
    qq_memory_clear: 'memory',
    qq_slang_query: 'slangQuery',
    qq_slang_submit: 'slangSubmit',
    qq_send_voice: 'sendVoice',
    qq_list_voices: 'sendVoice',
    qq_speak: 'sendVoice',
    // 下面这些曾经漏登记。漏一个不是"多注册一个工具"那么轻：桥接那边按 `v2ToolEnabled(flag)`
    // 在**调用期**一律 403，而这里不登记就等于"控制台显示已关闭、模型每次请求仍收到它的完整
    // 描述与参数 schema，然后调用它、再拿到 403"——既白烧 token（本文件开头 176 行起就是为省这份
    // token 才改注册期过滤的），又诱导模型误调。`qq_set_sticker_remark` 默认就是 `false`
    // （见 bridge.js 的 socialV2.tools 默认表），所以此前它一直是"默认关闭却仍然可见"。
    qq_send_poke: 'sendPoke',
    qq_react_emoji: 'reactEmoji',
    qq_recall_message: 'recallMessage',
    qq_get_message_images: 'getImages',
    qq_get_forward_msg: 'getForwardMsg',
    qq_list_stickers: 'listStickers',
    qq_list_faces: 'listStickers',
    qq_get_sticker_image: 'getStickerImage',
    qq_send_sticker: 'sendSticker',
    qq_collect_sticker: 'collectSticker',
    qq_get_self_image: 'getSelfImage',
    qq_send_self_image: 'sendSelfImage',
    qq_send_generated_image: 'sendGeneratedImage',
    qq_send_web_image: 'sendWebImage',
    qq_extract_and_send_video: 'sendExtractedVideo',
    qq_sticker_note: 'stickerNote',
    qq_set_sticker_remark: 'setStickerRemark',
    qq_roll_dice: 'trpgDice',
    qq_trpg_sheet: 'trpgDice',
    qq_reminder_add: 'reminders',
    qq_reminder_list: 'reminders',
    qq_reminder_remove: 'reminders',
    music_listen: 'music',
    music_search: 'music',
    qq_share_music: 'music',
    qq_compose_music: 'composeMusic',
    bili_read_video: 'biliReadVideo',
    bili_get_user_dynamics: 'biliReadVideo',
    bili_read_dynamic_comments: 'biliReadVideo',
    bili_search_videos: 'biliSearchVideos',
    wechat_pat: 'sendPoke',
    wechat_send_file: 'sendGeneratedImage',
};
export function registerDesktopMemory({ server, agentApi, serializeModelData, RAW_SELF_KEY_ENV, BOUND_AGENT_TOKEN_ENV, SELF_KEY_DENIAL, SHARED_MEMORY_CATEGORIES, desktopOwnerHeaders, }) {
    if (!RAW_SELF_KEY_ENV && !BOUND_AGENT_TOKEN_ENV) {
        server.tool('desktop_hakimi_memory_list', '【仅限 Antigravity 桌面 IDE 编程窗口调用 · 严禁在任何 QQ/微信/B站 聊天会话（含主人私聊）调用】在无会话 key 的桌面 IDE 窗口中读取与哈基米猫猫、桌面桌宠实时共用的「跨端共享记忆账本」（含主人私密记忆 owner、公开日常记忆 public 及群聊见闻 group_fun）。若当前上下文带有【目标会话】key（如 qq:private:* / qq:group:* / wechat:* / bili-dm:*），绝对禁止调用本工具，必须改调 qq_shared_memory_list！', {
            visibility: z
                .enum(['all', 'owner', 'public'])
                .optional()
                .describe('筛选可见层：all（默认）、owner（主人私密）、public（公开日常）'),
            category: z
                .enum(['all', ...SHARED_MEMORY_CATEGORIES])
                .optional()
                .describe('筛选分类：group_fun 为群聊见闻，qzone 为空间见闻'),
            keyword: z.string().optional().describe('可选搜索关键词'),
            limit: z.number().int().min(1).max(100).optional().describe('返回条数，默认 50'),
        }, async ({ visibility = 'all', category = 'all', keyword = '', limit = 50 }) => {
            if (RAW_SELF_KEY_ENV || BOUND_AGENT_TOKEN_ENV)
                return { content: [{ type: 'text', text: SELF_KEY_DENIAL }], isError: true };
            try {
                const q = new URLSearchParams({ visibility, category, keyword, limit: String(limit) });
                const route = category === 'qzone' ? 'qzone/list' : 'list';
                const data = await agentApi(`/api/shared-memory/desktop/${route}?${q.toString()}`, {
                    headers: desktopOwnerHeaders(),
                    timeoutMs: 15000,
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return {
                    content: [{ type: 'text', text: `读取跨端共享记忆失败：${error?.message ?? error}` }],
                    isError: true,
                };
            }
        });
        server.tool('desktop_hakimi_memory_add', '【仅限 Antigravity 桌面 IDE 编程窗口调用 · 严禁在任何 QQ/微信/B站 聊天会话（含主人私聊）调用】在无会话 key 的桌面 IDE 窗口中向「跨端共享记忆账本」写入记忆（默认 visibility="owner" 仅在桌面端、桌宠与主人私聊互通，公开群聊物理不可见；设为 "public" 则公开群聊也可自然提及）。若当前上下文带有【目标会话】key，绝对禁止调用本工具，必须改调 qq_shared_memory_add！', {
            content: z.string().min(1).max(360).describe('要同步给哈基米记住的内容（简明扼要的一句话）'),
            visibility: z
                .enum(['owner', 'public'])
                .optional()
                .describe('可见范围：owner（默认，仅主人私聊与桌面互通）或 public（公开群聊也可提及的脱敏日常）'),
            category: z
                .enum(SHARED_MEMORY_CATEGORIES)
                .optional()
                .describe('分类：preference（喜好约定）、event（近期动态）、note（备忘）、group_fun（群聊见闻）、qzone（空间见闻）'),
            pinned: z.boolean().optional().describe('是否置顶常驻（不随容量淘汰），默认 false'),
        }, async (args) => (await loadSharedMemory()).desktopHakimiMemoryAdd(args, { BOUND_AGENT_TOKEN_ENV, agentApi, desktopOwnerHeaders, serializeModelData, RAW_SELF_KEY_ENV, SELF_KEY_DENIAL }));
        server.tool('desktop_hakimi_memory_delete', '【仅限 Antigravity 桌面 IDE 编程窗口调用 · 严禁在任何 QQ/微信/B站 聊天会话调用】按 id 删除一条过时的跨端共享记忆。', {
            id: z.string().describe('记忆条目 ID（如 sm_xxxxxx，可先通过 desktop_hakimi_memory_list 查询）'),
        }, async (args) => (await loadSharedMemory()).desktopHakimiMemoryDelete(args, { BOUND_AGENT_TOKEN_ENV, agentApi, desktopOwnerHeaders, serializeModelData, RAW_SELF_KEY_ENV, SELF_KEY_DENIAL }));
    }
}
export function registerSharedMemory({ server, agentApi, serializeModelData, SHARED_MEMORY_CATEGORIES, sharedMemoryKeyGuard, resolveBoundKey, canonicalSharedMemoryKey, }) {
    server.tool('qq_shared_memory_list', '【QQ / 微信 / B站 聊天会话专用（含主人私聊与公开群聊）】查看跨端共享记忆账本（主人私聊会话可查看完整 owner+public 共享记忆，公开群聊仅返回脱敏公开日常记忆）。所有带会话 key 的聊天回合（包括主人 QQ/微信私聊）查询共享记忆必须使用本工具，严禁误调 desktop_hakimi_memory_*。', {
        key: z.string().describe('当前会话 key，格式 qq:group:群号、qq:private:QQ号、wechat:* 或 bili-dm:UID'),
        token: z.string().describe('当前会话令牌'),
        keyword: z.string().optional().describe('可选搜索关键词'),
    }, async (args) => (await loadSharedMemory()).qqSharedMemoryList(args, { sharedMemoryKeyGuard, canonicalSharedMemoryKey, agentApi, serializeModelData, resolveBoundKey }));
    server.tool('qq_shared_memory_add', '【QQ / 微信 / B站 聊天会话专用（含主人私聊与公开群聊）】将需要长期记住的事项写入共享记忆与本地分层记忆：① 对方科普新设定、纠正你的记忆偏差或交代新近况/偏好/约定时，答复“记好了/记住了”前调用本工具落盘（主人私聊默认 owner 私密层，群聊自动锁定为 public）；② 群聊遇到好玩梗或群友趣事时记录。聊天会话（含主人私聊）必须使用本工具，严禁误调 desktop_hakimi_memory_*。', {
        key: z.string().describe('当前会话 key，格式 group:群号、private:QQ号 或 bili-dm:UID'),
        token: z.string().describe('当前会话令牌'),
        content: z.string().min(1).max(360).describe('简明记录内容（勿包含任何隐私或凭据）'),
        visibility: z
            .enum(['owner', 'public'])
            .optional()
            .describe('可见层（群聊会话会被服务端强制锁定为 public）'),
        category: z
            .enum(SHARED_MEMORY_CATEGORIES.filter((c) => c !== 'qzone'))
            .optional()
            .describe('聊天记忆分类'),
    }, async (args) => (await loadSharedMemory()).qqSharedMemoryAdd(args, { sharedMemoryKeyGuard, canonicalSharedMemoryKey, agentApi, serializeModelData, resolveBoundKey }));
}
export function registerExtendedMediaTools({ server, cfg, agentApi, agentApiLongPoll, serializeModelData, }) {
    const ctx = { cfg, server, agentApiLongPoll, serializeModelData, agentApi };
    registerExtractedVideo(ctx);
    registerBiliMedia(ctx);
    registerImageTools(ctx);
    registerImageGeneration(ctx);
    registerStickerTools(ctx);
    registerForwardReader(ctx);
    registerWechatTools(ctx);
}
function registerExtractedVideo({ cfg, server, agentApiLongPoll, serializeModelData }) {
    if (cfg.socialV2?.tools?.sendExtractedVideo !== false) {
        server.tool('qq_extract_and_send_video', '解析微博（含 t.cn 短链、weibo.com/tv/show/1034:...、video.weibo.com、weibo.com/<uid>/<bid>、m.weibo.cn/detail/<id> 及自动访客凭证）、小红书（xiaohongshu.com / xhslink.com）、抖音分享链（v.douyin.com / iesdouyin.com）、B站（bilibili.com / b23.tv）、X/Twitter 或公网网页中的视频流，内置全链路 SSRF 防护与视频容器魔数校验，无需预装 yt-dlp 即可提取受控本地 MP4。默认 sendToChat=true 直接把提取出的 MP4 视频发到当前 QQ 群/私聊或微信会话（解决群友打不开微博等外链视频的问题，支持 caption 与 throughSeq 一步收尾）；若对方只是让你“看看这个微博视频讲了啥”而无需把视频发到群里，可传 sendToChat=false 仅落盘受控 media-cache（原片 ≤14MB 零转码直存，超限自动压缩至 ≤14MB）返回 filePath 供 read_file 原生观看。', extractedVideoFields(z), async (args) => (await loadMedia()).qqExtractAndSendVideo(args, { agentApiLongPoll, serializeModelData }));
    }
}
function registerBiliMedia({ cfg, server, agentApiLongPoll, serializeModelData }) {
    if (cfg.bilibili?.enabled === true && cfg.bilibili?.digestForwardEnabled === true) {
        server.tool('qq_send_bili_digest_forward', '将 B 站视频链接、已缓存/提取的 MP4 视频文件与省流总结打包成合并转发聊天记录发送到当前会话（协议端不支持转发内嵌视频时自动降级为「合并转发 + 单独补发视频」）。请先用 bili_read_video + read_file（或复用 3 天看片笔记）了解视频内容后再调用本工具，并可传 throughSeq 一步标已读收尾；若前次返回 pendingDelivery=true 可传 taskId 查询进度，若返回 partialSuccess=true 且需仅补发视频可传 videoOnly=true。', biliDigestFields(z), async (args) => (await loadMedia()).qqSendBiliDigestForward(args, { agentApiLongPoll, serializeModelData }));
    }
}
function registerImageTools({ cfg, server, agentApi, serializeModelData }) {
    if (cfg.socialV2?.tools?.sendWebImage !== false) {
        server.tool('qq_send_web_image', '通过公网 http(s) 图片链接直接把图片发到当前 QQ 会话（先用 web_image_search 搜图，或发送聊天/网页里的公网图片 URL）。桥接内置 SSRF 防护、PNG/JPEG/GIF/WebP 魔数校验与防盗链 fallbackUrl 自动兜底；支持带 throughSeq 一步收尾。如果搜到特别好用的梗图，也可以顺便用 qq_collect_sticker 传 imageUrl 收藏入库。', webImageFields(z), async (args) => (await loadMedia()).qqSendWebImage(args, { agentApi, serializeModelData }));
    }
}
function registerImageGeneration({ cfg, server, agentApiLongPoll, serializeModelData }) {
    if (cfg.socialV2?.tools?.sendGeneratedImage !== false) {
        function normalizeCodexShape(raw) {
            const s = String(raw || '')
                .trim()
                .toLowerCase();
            if (!s)
                return '1:1 square';
            if (s.includes('9:16') ||
                s.includes('3:4') ||
                s.includes('vertical') ||
                s.includes('portrait') ||
                s.includes('竖')) {
                return '9:16 vertical';
            }
            if (s.includes('16:9') ||
                s.includes('4:3') ||
                s.includes('landscape') ||
                s.includes('horizontal') ||
                s.includes('横')) {
                return '16:9 landscape';
            }
            return '1:1 square';
        }
        server.tool('qq_codex_generate_image', '按生图工作室所选接口画图或改图，自动匹配本地参考图并发送到当前会话，不需再调 qq_send_generated_image。改图用 referenceMessageIds，配文用 caption。后台画图时群聊可传 startMessage 作为开画提示。queued=true 表示已接单，直接结束本轮，不等待、不重画、不声称已发图。', generatedImageFields(z), async ({ key, token, prompt, startMessage, caption, shape, referenceMessageIds, referenceTagIds, disableAutoRef, replyToMessageId, atUserId, }) => {
            try {
                const body = {
                    key,
                    prompt,
                    ...(startMessage?.trim() ? { startMessage: startMessage.trim() } : {}),
                    shape: normalizeCodexShape(shape),
                    referenceMessageIds: Array.isArray(referenceMessageIds) ? referenceMessageIds.map(String) : [],
                };
                if (typeof caption === 'string' && caption.trim() !== '') {
                    body.caption = caption.trim();
                }
                if (Array.isArray(referenceTagIds) && referenceTagIds.length > 0) {
                    body.referenceTagIds = referenceTagIds
                        .map((x) => String(x ?? '').trim())
                        .filter(Boolean)
                        .slice(0, 3);
                }
                if (disableAutoRef === true) {
                    body.disableAutoRef = true;
                }
                if (replyToMessageId !== undefined &&
                    replyToMessageId !== null &&
                    String(replyToMessageId).trim() !== '') {
                    body.replyToMessageId = String(replyToMessageId).trim();
                }
                if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
                    body.atUserId = String(atUserId).trim();
                }
                const data = await agentApiLongPoll('/api/socialV2/codex-generate-image', {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers: { 'x-agent-token': token },
                    timeoutMs: 172000,
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return {
                    content: [{ type: 'text', text: `Codex 生图失败：${error?.message ?? error}` }],
                    isError: true,
                };
            }
        });
    }
}
function registerStickerTools({ cfg, server, agentApi, serializeModelData }) {
    if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.stickerNote !== false) {
        server.tool('qq_sticker_note', '给一个收藏表情记录你自己的理解/备注/标签/用法，供以后选择表情时参考。这是本地记忆，不会修改 QQ 账号的官方备注；适合对没有备注的表情看图后记住含义。', {
            key: z
                .string()
                .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
            token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
            stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）'),
            note: z.string().optional().describe('你理解的表情含义/适合场景，最多 200 字'),
            tags: z.array(z.string()).optional().describe('可选标签，如 ["嘲讽","笑哭","怼人"]'),
            usage: z.string().optional().describe('可选用法说明，最多 200 字'),
        }, async (args) => (await loadMedia()).qqStickerNote(args, { agentApi, serializeModelData }));
    }
    if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.setStickerRemark !== false) {
        server.tool('qq_set_sticker_remark', '修改 QQ 账号里收藏表情的官方备注（desc）。这是写操作，会直接影响 QQ 账号的表情备注；仅在管理员明确允许（socialV2.tools.setStickerRemark=true）时可用。一般优先用 qq_sticker_note 记录自己的理解，不要随意改官方备注。', {
            key: z
                .string()
                .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
            token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
            stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）'),
            remark: z.string().describe('新的表情备注，最多 50 字'),
        }, async (args) => (await loadMedia()).qqSetStickerRemark(args, { agentApi, serializeModelData }));
    }
}
function registerForwardReader({ cfg, server, agentApi, serializeModelData }) {
    // ── 合并转发消息查看工具（二代仿真模式） ────────────────────────────────────
    if (cfg.socialV2?.tools?.getForwardMsg !== false) {
        server.tool('qq_get_forward_msg', '查看当前会话中出现的合并转发消息/分享聊天记录内容（只读）。当消息文本里出现 `[转发消息 id=...]`，或消息带 `forwardIds` / `hasForward: true` 时调用。只能查看当前会话确实收到过的转发消息 id。返回内容包含每条消息的 text、media（含节点 `mediaMessageId`）与 nestedForwardIds：**合并转发内的图片按每批 5 张内联返回**（若总图片超过 5 张，返回头会明确提示剩余张数，传 `imageOffset=5, 10, 15…` 即可翻页读完所有图片，翻页自动省略重复聊天文本省 token；若某张细节需放大可传 `imageIndex=1..总图数`；若某张是超长截图 `isLongImage=true`，可传 `imageIndex=N, sliceIndex=2..M` 按段高清阅读）；**合并转发内的视频按每批最多 2 个双槽并行落盘**受控缓存目录返回 `filePath` 供 `read_file` 原生观看（若视频超过 2 个会提示剩余数量，传 `videoOffset=2, 4…` 翻页获取或用节点 `mediaMessageId` 调 `qq_get_message_video` 点播）。', forwardMessageFields(z), (args) => readForwardMessage(args, agentApi, serializeModelData));
    }
}
function registerWechatTools({ cfg, server, agentApi, serializeModelData }) {
    // ── 微信 4.x 原生拍一拍与工作区文件投递工具（净室实现） ─────────────────────
    if (cfg.socialV2?.tools?.sendPoke !== false) {
        server.tool('wechat_pat', '在微信 4.x 会话中发送微信「拍一拍」（群聊或私聊）。群聊可传 targetUserId 指定要拍的群友昵称（省略则自动回拍最近发言人）；单拍不发文字时推荐顺带传 throughSeq 一步完成已读收尾。', {
            key: z.string().describe('微信会话 key，格式 wechat:group:ID 或 wechat:private:ID'),
            token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
            targetUserId: z
                .union([z.string(), z.number()])
                .optional()
                .describe('可选：群聊要拍的群友微信昵称（兼容 targetName 别名；省略则自动回拍最近发言人）'),
            throughSeq: z
                .union([z.number(), z.string()])
                .optional()
                .describe('可选：顺带确认已读的水位 readThroughSeq，单拍不说话时一步收尾'),
        }, async (args) => (await loadMedia()).wechatPat(args, { agentApi, serializeModelData }));
    }
    if (cfg.socialV2?.tools?.sendGeneratedImage !== false) {
        server.tool('wechat_send_file', '向当前微信 4.x 会话发送受控安全目录内的本地文件或高清原图（仅限 cat-workspace/、生图目录 brain/ 或 media-cache/ 下的非敏感文件，最大 25MB）。可选附带 caption 简短说明与 throughSeq 一步标已读收尾。', {
            key: z.string().describe('微信会话 key，格式 wechat:group:ID 或 wechat:private:ID'),
            token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
            filePath: z
                .string()
                .min(1)
                .max(600)
                .describe('待发送文件本地路径（支持 cat-workspace/ 相对路径或受控目录绝对路径）'),
            fileName: z.string().max(96).optional().describe('可选：发到微信时展示的文件名'),
            caption: z.string().max(300).optional().describe('可选：随文件一起发出的简短说明文字'),
            throughSeq: z
                .union([z.number(), z.string()])
                .optional()
                .describe('可选：传入快照 readThroughSeq 一步标已读收尾'),
        }, async (args) => (await loadMedia()).wechatSendFile(args, { agentApi, serializeModelData }));
    }
}
function registerScheduledTools(ctx) {
    registerReminders(ctx);
    if (ctx.cfg.socialV2?.enabled !== false) {
        registerCare(ctx);
        registerCareFollowup(ctx);
    }
    registerNcmRoom(ctx);
    registerNcmQueue(ctx);
    registerNcmAnalysis(ctx);
}
function registerReminders({ cfg, server, agentApi, resolveBoundKey, canonicalKey, serializeModelData, }) {
    if (cfg.socialV2?.tools?.reminders !== false) {
        server.tool('qq_reminder_add', '设置跨会话持久化每日闹钟或定时提醒（写入独立文件 state/reminders.json，即使上下文瘦身、重置会话或重启插件都不会丢失）。每天/工作日/单次到点会自动唤醒当前会话发消息提醒对方。', {
            key: z
                .string()
                .describe('当前会话 key，格式 qq:group:群号 或 qq:private:QQ号（原样透传唤醒消息里的会话 key）'),
            token: z.string().describe('当前会话令牌'),
            scheduleType: z
                .enum(['daily', 'weekdays', 'once'])
                .describe('周期类型：daily=每天，weekdays=仅周一至周五，once=指定日期单次'),
            time: z.string().describe('北京时间触发时间，格式 HH:MM（24小时制，如 07:30 或 21:00）'),
            message: z.string().min(1).max(200).describe('到点提醒内容/待办事项（如：叫主人起床、提醒喝水吃药）'),
            date: z
                .string()
                .optional()
                .describe('仅 scheduleType="once" 可选：YYYY-MM-DD；留空自动顺延今日未过时间或明日'),
            speakVoice: z
                .boolean()
                .optional()
                .describe('是否期望到点时顺便发一条语音条（仅控制台启用了 TTS 时生效）'),
        }, async (args) => (await loadSchedule()).qqReminderAdd(args, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }));
        server.tool('qq_reminder_list', '查询当前 QQ 会话已保存的持久化闹钟与定时提醒列表（包含 id、时间、周期、内容与启用状态）。', {
            key: z
                .string()
                .describe('当前会话 key，格式 qq:group:群号 或 qq:private:QQ号（原样透传唤醒消息里的会话 key）'),
            token: z.string().describe('当前会话令牌'),
        }, async (args) => (await loadSchedule()).qqReminderList(args, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }));
        server.tool('qq_reminder_remove', '删除当前 QQ 会话的一条持久化闹钟或定时提醒（按 qq_reminder_list 返回的 id 删除）。', {
            key: z
                .string()
                .describe('当前会话 key，格式 qq:group:群号 或 qq:private:QQ号（原样透传唤醒消息里的会话 key）'),
            token: z.string().describe('当前会话令牌'),
            id: z.string().min(1).describe('要删除的提醒 id（如 rem_a1b2c3d4）'),
        }, async (args) => (await loadSchedule()).qqReminderRemove(args, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }));
    }
}
function registerCare({ server, resolveBoundKey, canonicalKey, agentApi, serializeModelData }) {
    server.tool('qq_schedule_view', '查看你自己（猫猫）的 AGY 每日日程完整安排（今天/明天/昨天几点在哪、做什么、穿什么、手边有什么）。当群友问你今天有什么安排、刚才在干嘛、穿什么出门时调用。', {
        key: z
            .string()
            .describe('当前会话 key，格式 qq:group:群号 或 qq:private:QQ号（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('当前会话令牌'),
        day: z.enum(['today', 'tomorrow', 'yesterday']).optional().describe('查看哪一天的日程，默认 today'),
    }, async (args) => (await loadSchedule()).qqScheduleView(args, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }));
    server.tool('qq_schedule_adjust', '临时调整你自己（猫猫）的今日/明日日程计划（例如被群友约出去玩、临时换了一套衣服、决定加班或摸鱼宅家），改动会持久化并在之后对话与自拍穿搭联动中生效。', {
        key: z
            .string()
            .describe('当前会话 key，格式 qq:group:群号 或 qq:private:QQ号（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('当前会话令牌'),
        activity: z.string().min(1).max(140).describe('调整后在做什么'),
        start: z.string().optional().describe('可选开始时间 HH:MM（不填则自动修改当前时段）'),
        end: z.string().optional().describe('可选结束时间 HH:MM'),
        scene: z.string().optional().describe('可选所在场景/地点'),
        outfit: z.string().optional().describe('可选穿搭名（会尽量对齐 AGY 生图工作室衣柜）'),
        outfitNote: z.string().optional().describe('可选穿搭细节备注'),
        reason: z.string().optional().describe('可选变动原因（例如：临时答应群友去看电影）'),
    }, async (args) => (await loadSchedule()).qqScheduleAdjust(args, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }));
}
function registerCareFollowup({ server, resolveBoundKey, canonicalKey, agentApi, serializeModelData, }) {
    server.tool('qq_owner_proactive_control', '管理员私聊主动搭话、休眠开关、三档事件催促闹钟与 6 时段作息权重自主控制工具（仅管理员 QQ 私聊可用）。', proactiveControlFields(z), async (args) => (await loadSchedule()).qqOwnerProactiveControl(args, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }));
}
function registerNcmRoom({ server, agentApi, resolveBoundKey, desktopOwnerHeaders, serializeModelData, }) {
    // ── 网易云音乐「一起听」与歌曲链接高潮试听工具集 ──────────────────────────────
    server.tool('ncm_room_join', '创建网易云音乐「一起听」房间，或接受主人发来的邀请链接/短链/roomId 加入一起听房间（仅主人私聊或桌面端可用）。', {
        input: z
            .string()
            .optional()
            .describe('可选：一起听邀请链接、163cn.tv 短链、分享文案或 roomId；留空则主动创建新房间并返回邀请链接'),
        key: z
            .string()
            .optional()
            .describe('当前会话 key（client-ls / 非 agy-cli 模式下请透传系统提供的目标会话 key）'),
        token: z
            .string()
            .optional()
            .describe('当前会话令牌（client-ls / 非 agy-cli 模式下请透传系统提供的会话令牌）'),
    }, async (args) => (await loadNcm()).ncmRoomJoin(args, { agentApi, desktopOwnerHeaders, serializeModelData, resolveBoundKey }));
    server.tool('ncm_room_status', '查询当前网易云小号登录态、「一起听」房间实时曲目、当前播放秒数、当前句前后同步歌词以及本机客户端状态（只读；仅主人私聊或桌面端）。', {
        key: z.string().optional().describe('当前会话 key（client-ls / 非 agy-cli 模式下请透传目标会话 key）'),
        token: z.string().optional().describe('当前会话令牌（client-ls / 非 agy-cli 模式下请透传会话令牌）'),
    }, async (args) => (await loadNcm()).ncmRoomStatus(args, { agentApi, desktopOwnerHeaders, serializeModelData, resolveBoundKey }));
}
function registerNcmQueue({ server, agentApi, resolveBoundKey, desktopOwnerHeaders, serializeModelData, }) {
    server.tool('ncm_queue_control', '在网易云「一起听」房间内搜歌（search）、推歌入队（add）、切歌/切下一首（next）或切换播放模式（mode，仅主人私聊或桌面端可用）。', {
        action: z
            .enum(['add', 'next', 'mode', 'search'])
            .describe('操作：search=只读搜歌核对候选版本；add=搜歌或按 songId/链接推歌进房间；next=切歌（不传 query/songId 直接切房间队列下一首，传入则立即插播切到该曲）；mode=切换播放模式'),
        query: z
            .string()
            .optional()
            .describe('action 为 search / add / next 时可选：搜歌关键词（如“夏夜晚风 伍佰”）或网易云歌曲链接'),
        songId: z
            .union([z.string(), z.number()])
            .optional()
            .describe('action 为 add / next / search 时可选：指定网易云纯数字 songId'),
        playMode: z
            .string()
            .optional()
            .describe('action="mode" 时必填：ORDER_LOOP（兼容 LIST_LOOP）/ SINGLE_LOOP / RANDOM'),
        key: z.string().optional().describe('当前会话 key（client-ls 聊天须透传；绑定 CLI 或桌面端可省略）'),
        token: z.string().optional().describe('当前会话令牌（client-ls 聊天须透传；绑定 CLI 或桌面端可省略）'),
    }, async (args) => (await loadNcm()).ncmQueueControl(args, { agentApi, desktopOwnerHeaders, serializeModelData, resolveBoundKey }));
    server.tool('ncm_get_lyrics', '读取网易云当前播放歌曲或指定 songId 在某个播放秒数附近的逐字/LRC 歌词窗口（只读）。', {
        songId: z
            .union([z.string(), z.number()])
            .optional()
            .describe('可选：网易云 songId；留空默认取当前一起听房间正在播放的歌曲（仅主人）'),
        positionSec: z
            .number()
            .min(0)
            .optional()
            .describe('可选：定位秒数；主人留空默认取当前房间实时播放进度，其他会话默认 0 秒'),
        key: z.string().optional().describe('当前会话 key（client-ls 聊天须透传；绑定 CLI 或桌面端可省略）'),
        token: z.string().optional().describe('当前会话令牌（client-ls 聊天须透传；绑定 CLI 或桌面端可省略）'),
    }, async (args) => (await loadNcm()).ncmGetLyrics(args, { agentApi, desktopOwnerHeaders, serializeModelData, resolveBoundKey }));
}
function registerNcmAnalysis({ server, resolveBoundKey, agentApi, desktopOwnerHeaders, serializeModelData, }) {
    server.tool('ncm_analyze_track', '解析网易云歌曲（传 songId 或链接）获取完整整首/指定时长音频与歌词，或将收听后的结构化听感卡片按 Song ID 永久缓存（已缓存曲目直接返回卡片+歌词，0 音频消耗）。当返回 audioFilePath 时请调用 read_file(Path=audioFilePath) 原生收听，主人或桌面端随后调用 action="save_card" 保存听感卡片。', {
        action: z
            .enum(['prepare', 'save_card'])
            .optional()
            .describe('prepare=解析歌曲/拉取缓存或整首/指定时长收听音频（默认）；save_card=保存收听后的结构化听感卡片（仅主人或桌面端）'),
        songId: z
            .union([z.string(), z.number()])
            .optional()
            .describe('网易云 songId（prepare 时可留空取当前房间歌曲；save_card 时必填）'),
        url: z.string().optional().describe('prepare 时可选：网易云歌曲链接或 163cn.tv 短链'),
        clipSec: z
            .number()
            .int()
            .min(0)
            .max(1800)
            .optional()
            .describe('prepare 时可选：收听时长秒数（0 表示不设限收听整首，或填 15~1800 秒；不填按控制台设置）'),
        card: z
            .object({
            name: z.string().optional(),
            artist: z.string().optional(),
            album: z.string().optional(),
            style: z.string().optional().describe('曲风/流派，如 City Pop / 抒情摇滚'),
            mood: z.string().optional().describe('情绪氛围，如 温柔治愈 / 燃系热血'),
            vocals: z.string().optional().describe('人声与唱腔特点'),
            vocal: z.string().optional().describe('vocals 的兼容别名'),
            rhythm: z.string().optional().describe('节奏与编曲器乐特点'),
            highlight: z.string().optional().describe('副歌/记忆点亮点'),
            highlights: z.string().optional().describe('highlight 的兼容别名'),
            summary: z.string().optional().describe('一句话听感总结'),
        })
            .optional()
            .describe('action="save_card" 时传入结构化听感卡片'),
        key: z.string().optional().describe('当前会话 key（client-ls 聊天须透传；绑定 CLI 或桌面端可省略）'),
        token: z.string().optional().describe('当前会话令牌（client-ls 聊天须透传；绑定 CLI 或桌面端可省略）'),
    }, async (args) => (await loadNcm()).ncmAnalyzeTrack(args, { agentApi, desktopOwnerHeaders, serializeModelData, resolveBoundKey }));
}
