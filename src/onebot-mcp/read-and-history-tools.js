import { historySearchFields, historyContextFields, memoryAppendFields, memoryQueryFields, memoryRemoveFields, memoryClearFields, } from '../sensitive.js';
import { fallbackChannel } from '../runtime-paths.js';
import { shouldRegisterLegacyReadTools } from '../runtime-paths.js';
/**
 * 安全版 OneBot MCP 只读状态、历史上下文、等待观察、记忆黑话与 B站/抖音联动工具集
 * (src/onebot-mcp/read-and-history-tools.js)
 *
 * 从 src/mcp-onebot-safe.js 无环拆出，共享 server.tool 会话绑定门卫、SELF_KEY 校验与精简 schema 策略。
 */
import { z } from 'zod';
// Keep discovery synchronous. Optional services load on the first tool call.
const loadMemory = () => import('../v5/onebot-memory.js');
const loadBili = () => import('../v5/onebot-bili.js');
const loadDouyin = () => import('../v5/onebot-douyin.js');
const loadConversation = () => import('../v5/onebot-conversation.js');
export function registerOneBotReadAndHistoryTools(deps) {
    registerConversationTools(deps, registerPrompt, registerSearch);
    const { server, agentApi, serializeModelData } = deps;
    server.tool('qq_slang_query', '查看当前已确认的群聊黑话/梗/网络表达（只读）。返回已确认词条列表和格式化黑话表；遇到不熟悉的词可先查这里，再决定是否搜索/使用。', {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        q: z.string().optional().describe('可选搜索词，按词条/含义/用法/示例过滤'),
    }, async (args) => (await loadMemory()).qqSlangQuery(args, { agentApi, serializeModelData }));
    server.tool('qq_slang_submit', '把你在群里经常看到但不确定含义/用法的陌生词、黑话、梗或网络表达提交给管理员筛选。提交后进入候选库，管理员确认后会被写入黑话提示词，成为你后续可查询和使用的记忆。', {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        content: z.string().describe('要提交的陌生词/黑话/梗（最多 50 字）'),
        context: z.string().optional().describe('可选：你是在什么语境/哪条消息里看到的，帮助管理员判断'),
    }, async (args) => (await loadMemory()).qqSlangSubmit(args, { agentApi, serializeModelData }));
}
export function registerBiliAndDouyinMcpTools({ server, agentApi, desktopOwnerHeaders = () => ({}), serializeModelData, unquoteJsonString = (v) => v, }) {
    const callerAuthHeaders = (rawTok) => {
        const clean = String(rawTok || '').trim();
        return clean ? { 'x-agent-token': clean } : desktopOwnerHeaders();
    };
    const ctx = { server, agentApi, callerAuthHeaders, serializeModelData, unquoteJsonString };
    registerBiliOverview(ctx);
    registerVideoReader(ctx);
    registerVideoSearch(ctx);
    registerBiliMessages(ctx);
    registerDouyinBrowser(ctx);
    registerDouyinPlayback(ctx);
    registerDouyinViewer(ctx);
    registerDouyinListener(ctx);
    registerDouyinSocial(ctx);
}
function registerBiliOverview({ server, agentApi, callerAuthHeaders, serializeModelData }) {
    // ── Bilibili 联动与看片安全工具集 ────────────────────────────────────────────
    server.tool('bili_status', '查看当前 B 站（Bilibili）连接状态、已登录账号（昵称）、私信/评论发送开关与今日配额（只读）。主人会话可额外查看绑定 UID 与白名单。', {
        token: z
            .string()
            .optional()
            .describe('当前唤醒会话令牌（客户端免 CLI 模式下必填，见提示词【会话身份与令牌】）'),
    }, async (args) => (await loadBili()).biliStatus(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('qq_compose_music', '调用已安装的「AI 编曲工坊 (fluidsynth-composer)」受控通道：直接提交结构化多轨 MIDI 乐谱 JSON（不发进聊天框、不受单条消息字数截断限制），由宿主绑定当前会话并校验主人授权，在沙箱内编译 MIDI、调用 FluidSynth 渲染音频并按插件授权发回当前聊天。可选附带简短 replyText 与 throughSeq 一步收尾。', {
        key: z.string().describe('目标会话 key，例如 group:123456 或 private:123456'),
        token: z.string().describe('当前唤醒会话令牌（见提示词【会话身份与令牌】）'),
        score: z
            .union([z.record(z.string(), z.unknown()), z.string()])
            .describe('结构化乐谱对象或 JSON 字符串：{ title, tempo: 30..240, timeSignature?: [4,4], tracks: [{ instrument, volume?: 0..127, notes: [[pitch, beat, duration, velocity?], ...] }] }'),
        replyText: z
            .string()
            .max(400)
            .optional()
            .describe('可选：先向聊天发送的简短自然语言回复（切勿包含乐谱 JSON）'),
        throughSeq: z
            .number()
            .int()
            .nonnegative()
            .optional()
            .describe('可选：顺带标记已读的最大消息 seq，实现一步编曲发话收尾'),
    }, async (args) => (await loadBili()).qqComposeMusic(args, { agentApi, serializeModelData }));
    const dynamicFields = {
        token: z.string().optional().describe('当前唤醒会话令牌'),
        limit: z.number().int().min(1).max(30).optional(),
        cacheImages: z.boolean().optional().describe('缓存最多三张配图供 read_file 查看'),
    };
    const readDynamic = (route) => async ({ token, key: _ignoredKey, ...params }) => {
        const q = new URLSearchParams();
        for (const [name, value] of Object.entries(params)) {
            if (value !== undefined)
                q.set(name, value === true ? '1' : String(value));
        }
        try {
            const data = await agentApi('/api/bili/agent/' + route + '?' + q, {
                timeoutMs: 30000,
                headers: callerAuthHeaders(token),
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            const detail = String(error?.message ?? error ?? '').trim();
            return {
                content: [
                    { type: 'text', text: detail ? `无法读取 B 站动态或评论：${detail}` : '无法读取 B 站动态或评论' },
                ],
                isError: true,
            };
        }
    };
    server.tool('bili_get_user_dynamics', '按 UID 只读查看近期动态，返回评论区定位信息（必传 token，无需传 key）。', {
        ...dynamicFields,
        mid: z.string(),
    }, readDynamic('dynamics'));
    server.tool('bili_read_dynamic_comments', '用动态列表返回的 commentType 和 commentOid 查询热评和楼中楼（必传 token，无需传 key）。', {
        ...dynamicFields,
        commentType: z.number().int(),
        commentOid: z.string(),
        query: z.string().max(100).optional(),
        picturesOnly: z.boolean().optional(),
    }, readDynamic('dynamic-comments'));
}
function registerVideoReader({ server, agentApi, callerAuthHeaders, serializeModelData }) {
    server.tool('bili_read_video', '解析 QQ 聊天/私信里的 B 站视频链接或哔哩哔哩小程序卡片（BV/av/bilibili.com/b23.tv/bili2233.cn，只读；聊天唤醒回合必传 token，无需传 key）。注意：群聊中仅当收到群友明确指向性意图（@你、点名或明确请你帮忙看/总结/评价）或主人点播时才调用观看，群友随手互甩链接时切勿主动调用。默认 visual="native" 优先 720P 落盘 mp4 供 read_file 原生观看（群友点播 10 分钟内完整直看、超长自动拼接头尾各 5 分钟；主人点播 30 分钟内完整直看、超长自动拼接头尾各 15 分钟；原片 ≤14MB 零转码直存，超限自动压缩至 ≤14MB）。本地 mp4 缓存 1 天自动清理，看片笔记与已看去重记录缓存 3 天：首次看完后请传 saveNote="..." 保存 3 天看片笔记，3 天内再次聊到会直接返回 watchNote 笔记，不再重复观看消耗 token（仅当明确要求重看细节时传 forceRewatch=true）。', {
        target: z
            .string()
            .optional()
            .describe('视频 BV 号（如 BV1xx411c7mD）、av 号或完整的 bilibili.com / b23.tv / bili2233.cn 视频链接（也可使用别名 bvid 或 url）'),
        bvid: z.string().optional().describe('target 的别名：视频 BV 号（如 BV1xx411c7mD）'),
        url: z.string().optional().describe('target 的别名：完整 bilibili.com / b23.tv / bili2233.cn 视频链接'),
        page: z
            .number()
            .int()
            .min(1)
            .max(200)
            .optional()
            .describe('可选：多 P 视频的分集页码（默认取链接中的 ?p= 或第 1 集）'),
        visual: z
            .enum(['native', 'auto', 'grid', 'cover', 'none'])
            .optional()
            .describe('画面视觉模式：native（默认，落盘本地 mp4 供 read_file 原生观看，本地视频缓存1天、看片笔记缓存3天）、auto（无字幕九宫格/有字幕封面）、grid（3×3 九宫格）、cover（仅封面）、none（纯文本最省流）'),
        forceRewatch: z
            .boolean()
            .optional()
            .describe('可选：默认 false（3天内已看过直接复用看片笔记，不重复观看）；仅当对方明确要求重看画面细节时传 true（1天内零下载复用本地 mp4）'),
        saveNote: z
            .string()
            .max(2400)
            .optional()
            .describe('可选：首次原生看完视频后传入此参数保存 3 天看片笔记（记录画面细节、关键台词、梗点与观感；传入时仅写入笔记缓存，不会重新下载或观看视频）'),
        includeSubtitles: z.boolean().optional().describe('是否拉取视频字幕，默认 true'),
        includeComments: z.boolean().optional().describe('是否拉取热门评论，默认 true'),
        maxSubLines: z.number().int().min(10).max(400).optional().describe('最多返回多少行字幕，默认 120'),
        commentQuery: z.string().max(100).optional().describe('筛选正文或用户名包含关键词的热评及楼中楼'),
        picturesOnly: z.boolean().optional().describe('仅带图评论'),
        cacheImages: z.boolean().optional().describe('缓存最多三张命中配图供 read_file 查看'),
        maxComments: z.number().int().min(1).max(30).optional().describe('最多返回多少条热评，默认 10'),
        token: z
            .string()
            .optional()
            .describe('当前唤醒会话令牌（客户端免 CLI 模式下必填，见提示词【会话身份与令牌】）'),
    }, async (args) => (await loadBili()).biliReadVideo(args, { agentApi, serializeModelData, callerAuthHeaders }));
}
function registerVideoSearch({ server, agentApi, callerAuthHeaders, serializeModelData }) {
    server.tool('bili_search_videos', '按关键词在 B 站搜索相关视频列表（返回标题、BV号、UP主、播放量、时长与简介，只读；聊天唤醒回合必传 token，无需传 key）。', {
        keyword: z.string().optional().describe('搜索关键词（也可传 query）'),
        query: z.string().optional().describe('keyword 的别名：搜索关键词'),
        page: z.number().int().min(1).max(20).optional().describe('页码，默认 1'),
        limit: z.number().int().min(1).max(25).optional().describe('返回条数，默认 10'),
        token: z
            .string()
            .optional()
            .describe('当前唤醒会话令牌（客户端免 CLI 模式下必填，见提示词【会话身份与令牌】）'),
    }, async (args) => (await loadBili()).biliSearchVideos(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('bili_get_inbox', '查看当前已登录 B 站账号收到的最新「回复我的」与「@ 我的」通知列表（只读）。', {
        kind: z
            .enum(['all', 'reply', 'at'])
            .optional()
            .describe('通知类型：all（全部）、reply（回复我的）、at（@我的），默认 all'),
        limit: z.number().int().min(1).max(40).optional().describe('返回条数，默认 15'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌（见提示词【会话身份与令牌】）'),
    }, async (args) => (await loadBili()).biliGetInbox(args, { agentApi, serializeModelData, callerAuthHeaders }));
}
function registerDouyinBrowser({ server, agentApi, callerAuthHeaders, serializeModelData }) {
    // ── 抖音自主观看与专用浏览器工具集（本地专用 Edge/Chrome CDP + 严格安全护栏） ──
    server.tool('douyin_status', '读取抖音专用浏览器状态、当前正在播放的视频信息、北京时间时段预算、自主观看状态以及兴趣画像与观看记录摘要。', {
        token: z.string().optional().describe('可选：当前唤醒会话令牌（CLI 环境已自动注入，也可显式传入）'),
    }, async (args) => (await loadDouyin()).douyinStatus(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_open', '打开专用浏览器访问抖音推荐流（与日常浏览器资料隔离，入口视频默认暂停）；如需扫码登录或滑块验证，提醒用户直接在专用浏览器窗口手动完成。', {
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinOpen(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_search', '在抖音网页版搜索关键词，并返回当前可见视频列表及索引 index。', {
        query: z.string().min(1).max(120).describe('要搜索的关键词'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinSearch(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_open_video', '打开搜索结果（传 index）或公开抖音作品链接（https://www.douyin.com/video/<ID>）。', {
        index: z.number().int().min(0).optional().describe('douyin_search 返回列表中的 index'),
        url: z.string().optional().describe('抖音公开视频链接 https://www.douyin.com/video/...'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinOpenVideo(args, { agentApi, serializeModelData, callerAuthHeaders }));
}
function registerDouyinPlayback({ server, agentApi, callerAuthHeaders, serializeModelData }) {
    server.tool('douyin_open_live', '只读打开抖音直播间（https://live.douyin.com/<房间号>）或 B 站直播间（https://live.bilibili.com/<房间号>）。进入后仅支持用 douyin_observe 看画面与公屏弹幕、用 douyin_listen 听主播原声，禁止自动发直播弹幕或送礼。', {
        url: z
            .string()
            .describe('抖音或 B 站直播间链接（https://live.douyin.com/<房间号> 或 https://live.bilibili.com/<房间号>）'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinOpenLive(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_next', '切换到下一条抖音视频，并返回新视频的标题、作者与播放状态。', {
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinNext(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_previous', '切换到上一条抖音视频，并返回视频状态。', {
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinPrevious(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_pause_play', '暂停或播放当前正在看的抖音视频。', {
        action: z.enum(['pause', 'play']).describe('pause 暂停 / play 播放'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinPausePlay(args, { agentApi, serializeModelData, callerAuthHeaders }));
}
function registerDouyinViewer({ server, agentApi, callerAuthHeaders, serializeModelData }) {
    server.tool('douyin_observe', '抓取当前抖音视频或正在观看的直播间多帧画面拼成故事板截图（若页面跨域限制则自动截取页面画面），并连同作者/主播/标题/可见公屏弹幕一起返回给视觉模型看懂真实画面。同样适用于正在观看的直播间（按需采样画面/公屏弹幕/主播原声）。', {
        seconds: z.number().min(1).max(12).optional().describe('采样观察秒数，默认 3 秒'),
        frames: z.number().int().min(1).max(8).optional().describe('抽帧格数，默认 6 格'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinObserve(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_watch_control', '启动/停止有限时长自主刷抖音（严格受控制台北京时间时段与单轮分钟上限限制，遇验证立即停机），或生成今日 Markdown 观看日报。', {
        action: z
            .enum(['start', 'stop', 'report'])
            .describe('start 开始自主观看 / stop 停止自主观看并尝试暂停已连接页面的视频，只有 watch.pauseStatus 为 confirmed 才确认暂停，unconfirmed 为未确认，not_requested 为未请求 / report 生成今日观看日报'),
        date: z.string().optional().describe('仅 report 可选：指定日期 YYYY-MM-DD'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinWatchControl(args, { agentApi, serializeModelData, callerAuthHeaders }));
}
function registerDouyinListener({ server, agentApi, callerAuthHeaders, serializeModelData }) {
    server.tool('douyin_listen', '录制当前抖音视频或直播间 1~10 秒原声音轨（不读取麦克风）落盘为受控音频 filePath；直接调用 read_file(Path=filePath) 即可用 Gemini 原生收听视频对白、主播声音、语调和 BGM。同样适用于正在观看的直播间（按需采样画面/公屏弹幕/主播原声）。', {
        seconds: z.number().min(1).max(10).optional().describe('录制音轨秒数，范围 1~10，默认 8 秒'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinListen(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_window_mode', '仅针对抖音专用浏览器窗口切换静默最小化 (minimized) 或还原显示 (normal)，不会影响用户其他应用窗口。', {
        mode: z.enum(['minimized', 'normal']).describe('minimized 静默最小化 / normal 还原显示'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinWindowMode(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_social_status', '查看抖音站内社交外发白名单（allowedFriends）、各项开关（默认全关闭）、今日已执行账本及熔断暂停状态。', {
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinSocialStatus(args, { agentApi, serializeModelData, callerAuthHeaders }));
}
function registerDouyinSocial({ server, agentApi, callerAuthHeaders, serializeModelData }) {
    server.tool('douyin_forward_video', '在开启对应开关且目标好友精确命中许可白名单（allowedFriends）且未超今日限额与熔断时，将当前抖音视频转发给该好友。', {
        recipientName: z.string().min(1).max(40).describe('精确匹配许可白名单中的抖音好友昵称'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinForwardVideo(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_comment_video', '在开启对应开关且未超每日限额与熔断时，在当前抖音视频下发表单条公开评论（每条视频 videoId 永久仅允许评论一次；支持通过 mentions 或正文 @{昵称} 触发真实 @ 提及）。', {
        text: z.string().min(1).max(120).describe('公开评论内容（<=120 字，可用 @{昵称} 标记 @ 位置）'),
        mentions: z
            .array(z.string().min(1).max(60))
            .max(3)
            .optional()
            .describe('可选：需要真实触发抖音 @ 弹窗选中的用户昵称列表（最多 3 个）'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinCommentVideo(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('douyin_reply_dm', '在开启抖音自动回复/聊天开关（allowAutoReply）、目标好友精确命中许可白名单（allowedFriends）且未超今日限额与熔断时，在抖音网页版私信/群聊内发送一条聊天消息（群聊支持通过 mentions 或正文 @{昵称} 触发真实 @ 提及）。', {
        recipientName: z.string().min(1).max(40).describe('精确匹配许可白名单中的抖音好友或群聊名称'),
        text: z.string().min(1).max(180).describe('回复聊天文本（<=180 字，可用 @{昵称} 标记 @ 位置）'),
        mentions: z
            .array(z.string().min(1).max(60))
            .max(3)
            .optional()
            .describe('可选：需要真实触发抖音 @ 弹窗选中的群友昵称列表（最多 3 个）'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    }, async (args) => (await loadDouyin()).douyinReplyDm(args, { agentApi, serializeModelData, callerAuthHeaders }));
}
function registerPrompt({ server, agentApi, serializeModelData }) {
    // ── 二代仿真模式（reserved2）工具 ─────────────────────────────────────────
    // prettier-ignore
    server.tool('qq_get_prompt', '查看当前二代仿真模式的提示词/角色/推荐值/可用工具/当前唤醒配置（只读）。', {
        key: z.string().describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        section: z.enum(['all', 'role', 'config', 'memory']).optional().describe('按需只读取指定分块，避免单次返回过长被截断：回顾角色卡/人设请传 "role"；查唤醒与工具配置传 "config"；查会话记忆传 "memory"；默认 "all"')
    }, async ({ key, token, section }) => {
        try {
            const secQuery = section ? `&section=${encodeURIComponent(section)}` : '';
            const data = await agentApi(`/api/socialV2/prompt?key=${encodeURIComponent(key)}${secQuery}`, { headers: { 'x-agent-token': token } });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return { content: [{ type: 'text', text: `获取提示词失败：${error?.message ?? error}` }], isError: true };
        }
    });
}
function registerSearch({ server, agentApi, serializeModelData }) {
    function parseFlexibleTimeMs(val) {
        if (val === undefined || val === null || val === '')
            return 0;
        if (typeof val === 'number' && Number.isFinite(val))
            return val > 0 && val < 1e12 ? val * 1000 : val;
        const s = String(val).trim();
        if (/^\d+$/.test(s)) {
            const n = Number(s);
            return n > 0 && n < 1e12 ? n * 1000 : n;
        }
        const parsed = Date.parse(s);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    server.tool('qq_search_history', '在当前会话的更早历史聊天记录中按关键词、发言人或时间范围分页检索（只读，严格单会话隔离）。命中后可拿条目的 id 作为 eventId（也兼容直接传 id）传给 qq_get_history_context 查看前后完整上下文。', historySearchFields(z), async ({ key, token, query, sender, userId, daysAgo, startTime, endTime, limit, offset }) => {
        try {
            const qs = new URLSearchParams({ key });
            if (query)
                qs.set('q', query);
            if (sender)
                qs.set('sender', sender);
            if (userId)
                qs.set('userId', userId);
            if (Number(daysAgo) > 0)
                qs.set('daysAgo', String(daysAgo));
            const afterMs = parseFlexibleTimeMs(startTime);
            const beforeMs = parseFlexibleTimeMs(endTime);
            if (afterMs > 0)
                qs.set('afterTs', String(afterMs));
            if (beforeMs > 0)
                qs.set('beforeTs', String(beforeMs));
            if (limit !== undefined)
                qs.set('limit', String(limit));
            if (offset !== undefined)
                qs.set('offset', String(offset));
            const data = await agentApi(`/api/socialV2/history-search?${qs.toString()}`, {
                headers: { 'x-agent-token': token },
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return {
                content: [{ type: 'text', text: `历史聊天检索失败：${error?.message ?? error}` }],
                isError: true,
            };
        }
    });
    server.tool('qq_get_history_context', '按 QQ 快照 messageId 或历史 eventId 查看前后对话，或用 beforeId/limit 向前翻页（只读，严格单会话隔离）。', historyContextFields(z), async ({ key, token, eventId, messageId, before, after, beforeId, limit }) => {
        try {
            const qs = new URLSearchParams({ key });
            const parsedEventId = eventId !== undefined && eventId !== '' ? Number(eventId) : 0;
            if (parsedEventId > 0)
                qs.set('eventId', String(parsedEventId));
            else if (parsedEventId < 0 && messageId === undefined)
                qs.set('messageId', String(parsedEventId));
            if (messageId !== undefined)
                qs.set('messageId', String(messageId));
            if (before !== undefined)
                qs.set('before', String(before));
            if (after !== undefined)
                qs.set('after', String(after));
            if (Number(beforeId) > 0)
                qs.set('beforeId', String(beforeId));
            if (limit !== undefined)
                qs.set('limit', String(limit));
            const data = await agentApi(`/api/socialV2/history-context?${qs.toString()}`, {
                headers: { 'x-agent-token': token },
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return {
                content: [{ type: 'text', text: `获取历史上下文失败：${error?.message ?? error}` }],
                isError: true,
            };
        }
    });
}
function registerConversationTools({ server, ROOT, getAccess, agentApi, agentApiLongPoll, onebot, isAllowed, unquoteJsonString, legacyReadToolAllowed, serializeModelData, }, prompt, history) {
    server.tool('qq_status', '查询 QQ 机器人登录状态与账号信息（只读）。', {}, async () => {
        try {
            const login = (await onebot('get_login_info'));
            let status = {};
            try {
                status = (await onebot('get_status'));
            }
            catch (cause) {
                fallbackChannel.publish('onebot-mcp.read-and-history-tools:fallback:registerOneBotReadAndHistoryTools.onebot', cause);
            }
            return {
                content: [
                    { type: 'text', text: serializeModelData({ ...login, online: status.online, good: status.good }) },
                ],
            };
        }
        catch (error) {
            return {
                content: [{ type: 'text', text: `查询失败：${error?.message ?? error}` }],
                isError: true,
            };
        }
    });
    const registerLegacyReadTools = shouldRegisterLegacyReadTools(ROOT);
    const ctx = {
        registerLegacyReadTools,
        server,
        legacyReadToolAllowed,
        getAccess,
        onebot,
        isAllowed,
        serializeModelData,
        agentApi,
        unquoteJsonString,
        agentApiLongPoll,
    };
    registerGroups(ctx);
    registerMessaging(ctx);
    prompt(ctx);
    registerInbox(ctx);
    history(ctx);
    registerHistory(ctx);
    registerObservation(ctx);
    registerCommunity(ctx);
    registerMemoryWrites(ctx);
    registerMemoryDeletion(ctx);
}
function registerGroups({ registerLegacyReadTools, server, legacyReadToolAllowed, getAccess, onebot, isAllowed, serializeModelData, agentApi, }) {
    if (registerLegacyReadTools) {
        server.tool('qq_list_groups', '列出机器人所在的全部 QQ 群（只读）：群号、群名。', {}, async () => (await loadConversation()).qqListGroups({ serializeModelData, legacyReadToolAllowed, getAccess, onebot, isAllowed }));
    }
    // 群成员列表：**换成 v2 形态**（key + token）。
    //
    // 为什么不再沿用旧的无令牌版本：它是 qq-chat-v2 预设里唯一被点名的"拿 QQ 号"的途径
    // （见 dsh/agent-presets/qq-chat-v2/agent.cordis.yml 第 6 条），但旧版在 reserved2 下必然 403
    // —— 预设教模型用一个永远失败的工具，等于每次都白烧一步。改成 v2 后同一个名字在两种模式下都成立。
    server.tool('qq_get_group_members', '列出指定群的成员（只读）：QQ 号、昵称、群名片。等特定的人、要 @ 某个人、或需要确认谁在群里时用；QQ 号取返回里的 userId。只返回白名单群，且只读取桥接允许的会话。', {
        key: z.string().describe('会话 key，格式 qq:group:群号（仅支持群聊）'),
        token: z
            .string()
            .optional()
            .describe('会话令牌（见唤醒提示中的【会话令牌】；closed-agent 模式不需要）'),
        limit: z.number().optional().describe('最多返回多少成员，默认 50，最大 100'),
    }, async (args) => (await loadConversation()).qqGetGroupMembers(args, { agentApi, serializeModelData }));
    if (registerLegacyReadTools) {
        server.tool('qq_get_group_history', '获取指定群的最近消息历史（只读）。messageSeq 可选：从该消息序号往前取。注意：是否可用取决于 OneBot 网关 是否实现 get_group_msg_history。', {
            groupId: z.union([z.number(), z.string()]).describe('群号'),
            messageSeq: z.number().optional().describe('起始消息序号（可选）'),
        }, async (args) => (await loadConversation()).qqGetGroupHistory(args, { serializeModelData, legacyReadToolAllowed, getAccess, onebot, isAllowed }));
    }
}
function registerMessaging({ server, unquoteJsonString, agentApi, serializeModelData }) {
    server.tool('qq_send_group_message', '向指定 QQ 群发送一条纯文本消息；如需引用某条消息，可传 replyToMessageId（非零整数，可为负数），可先用 qq_get_recent_messages / qq_get_message_detail 查询。二代模式（reserved2）下这是可用的发送工具之一，但优先使用 qq_send_message；reserved2 下调用时必须携带会话令牌 token，否则会被拒绝。不要在发送后输出“已发送”类汇报。目标群必须命中系统白名单（config.json 的 allow.groups），否则拒绝。', {
        groupId: z.union([z.number(), z.string()]).describe('群号（必须在白名单内）'),
        message: z.string().describe('消息文本，纯文本，不要用 Markdown 或 CQ 码'),
        replyToMessageId: z
            .union([z.number(), z.string()])
            .optional()
            .describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
        token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填；closed-agent 模式不需要）'),
    }, async (args) => (await loadConversation()).qqSendGroupMessage(args, { agentApi, serializeModelData, unquoteJsonString }));
    server.tool('qq_reply', '在指定 QQ 群里引用/回复某条消息，并发送一条文本。适合群消息很多、需要明确“我回的是哪条”时使用；replyToMessageId 是被引用消息的 id（非零整数，QQ 消息 id 可能为负数），可先用 qq_get_recent_messages / qq_get_unread_messages / qq_get_message_detail 查到具体消息内容和 id。发送前桥接会校验该 id 存在且属于当前会话。二代模式下这是你正常可用的引用工具，但不要每条都引用。只有以下情况才需要引用：① 你这条消息指向的人或消息并非最新一条别人的消息（也就是你在回更早的某条）；② 你连续几句话里不同消息指代的是不同的消息或不同的人。其他情况（上下文唯一、刚在接同一条最新消息）不要引用，别让对方猜，也别为了用工具而用。reserved2 下调用时必须携带会话令牌 token。目标群必须命中系统白名单（config.json 的 allow.groups），否则拒绝。', {
        groupId: z.union([z.number(), z.string()]).describe('群号（必须在白名单内）'),
        replyToMessageId: z
            .union([z.number(), z.string()])
            .describe('被引用/回复的消息 id（非零整数，可为负数）'),
        message: z.string().describe('要发送的文本，纯文本，不要用 Markdown 或 CQ 码'),
        token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填；closed-agent 模式不需要）'),
    }, async (args) => (await loadConversation()).qqReply(args, { agentApi, serializeModelData, unquoteJsonString }));
    server.tool('qq_send_private_message', '向指定 QQ 好友发送一条私聊消息。若提供 replyToMessageId，会以 QQ 引用/回复形式发出（引用条 + 文本）。replyToMessageId 必须是非零整数消息 id（QQ 消息 id 可能为负数），可先用 qq_get_message_detail 查询。二代模式（reserved2）下这是可用的发送工具之一，但优先使用 qq_send_message；调用时必须携带会话令牌 token，否则会被拒绝。不要在发送后输出“已发送”类汇报。目标 QQ 必须命中系统白名单（config.json 的 allow.private），否则拒绝。', {
        userId: z.union([z.number(), z.string()]).describe('好友 QQ 号（必须在白名单内）'),
        message: z.string().describe('消息文本，纯文本，不要用 Markdown 或 CQ 码'),
        replyToMessageId: z
            .union([z.number(), z.string()])
            .optional()
            .describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
        token: z.string().optional().describe('二代会话令牌（reserved2 模式下必填；closed-agent 模式不需要）'),
    }, async (args) => (await loadConversation()).qqSendPrivateMessage(args, { agentApi, serializeModelData, unquoteJsonString }));
}
function registerInbox({ server, agentApi, serializeModelData }) {
    server.tool('qq_get_unread_messages', '查看未读消息，不自动标记已读。大量积压或快照 partial=true 时，用 afterSeq=readThroughSeq 从水位后按时间顺序补读；从最早未读开始传 0。', {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        limit: z.number().optional().describe('最多返回条数，默认 30，最大 100'),
        afterSeq: z
            .number()
            .int()
            .nonnegative()
            .max(Number.MAX_SAFE_INTEGER)
            .optional()
            .describe('读取本地 seq 大于此水位的最早一页；省略则沿用返回最新一页的旧行为'),
    }, async ({ key, token, limit, afterSeq }) => {
        try {
            const data = await agentApi(`/api/socialV2/unread?key=${encodeURIComponent(key)}&limit=${limit ?? 30}${afterSeq === undefined ? '' : `&afterSeq=${afterSeq}`}`, { headers: { 'x-agent-token': token } });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return {
                content: [{ type: 'text', text: `获取未读消息失败：${error?.message ?? error}` }],
                isError: true,
            };
        }
    });
    server.tool('qq_get_recent_messages', '查看指定会话的最近消息（只读），支持 offset 扩大范围；若需按关键词/发言人/时间翻查更早历史聊天，请使用 qq_search_history / qq_get_history_context。', {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        limit: z.number().optional().describe('最多返回条数，默认 20，最大 100'),
        offset: z.number().optional().describe('跳过最近 N 条，用于向前翻看更早消息，默认 0'),
    }, async ({ key, token, limit, offset }) => {
        try {
            const data = await agentApi(`/api/socialV2/recent?key=${encodeURIComponent(key)}&limit=${limit ?? 20}&offset=${offset ?? 0}`, { headers: { 'x-agent-token': token } });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return {
                content: [{ type: 'text', text: `获取最近消息失败：${error?.message ?? error}` }],
                isError: true,
            };
        }
    });
}
function registerHistory({ server, agentApi, serializeModelData }) {
    server.tool('qq_social_state', '查看指定会话的二代仿真状态：WakeConfig、未读数、上次唤醒原因、上次发言时间等（只读）。', {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    }, async (args) => (await loadConversation()).qqSocialState(args, { agentApi, serializeModelData }));
}
function registerObservation({ server, agentApiLongPoll, serializeModelData, agentApi }) {
    server.tool('qq_wait_for_messages', '等待分两种用途。首答前已读消息、只想确认有没有补充：用 purpose="reply"，按最后来信时间补足 quietMs 静默，已安静足够就立即返回；读取/思考时新到的消息也会返回，新消息重算静默。timeoutMs 是最长预算，不要求等满；预算到但 quiet=false 不代表对方已说完。此用途绝不代替沉睡前观察。等对方继续说、等回复或睡前观察：用默认 purpose="messages"；先等新消息，收到后才按 quietMs 等静默，没有新消息会等到 timeoutMs，单传 quietMs 不会缩短总等待。静默下限由后台配置，默认 10000ms。**返回里的 canSleepNow / countsAsObservation / hint 直接告诉你现在能不能收尾、该用多大的 timeoutMs——照它做，不要反复试**：canSleepNow=true 就可以直接 mark_read / set_wake_config；false 时按 hint 给的 timeoutMs 一次等满（更短的等待不算沉睡前观察，满足不了闸门）。直接看 newMessages、unreadCount 和 readThroughSeq，返回消息无需重复查询；仍有未展示未读才补读。决定潜水/收尾时才用默认用途加 timeoutMs=300000 完成沉睡前观察，不能把 5 分钟观察放在首答之前；短等待不能代替。全程无人说话返回 preSleepWaitSatisfied=true；观察期间来了新消息返回 preSleepWaitObserved=true，读后不需参与可收尾，参与回复则下次收尾重新观察。', {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        purpose: z
            .enum(['messages', 'reply'])
            .optional()
            .describe('默认 messages：等新消息/回复/睡前观察；reply：回复前短静默，计入最后来信后已过去的时间，绝不授予睡前观察资格'),
        timeoutMs: z
            .number()
            .optional()
            .describe('等待预算毫秒数，默认 30000、最大 600000；reply 达到静默即返回，不必等满；沉睡前观察用 messages 并传 300000'),
        minNewMessages: z
            .number()
            .optional()
            .describe('仅 messages 用途：至少等到多少条新消息才进入静默窗口，默认 1；reply 用途会忽略它'),
        quietMs: z
            .number()
            .optional()
            .describe('静默窗口毫秒数，建议 10000~12000；reply 从最后来信开始计时，messages 只在等到新消息后计时；后台默认至少 10000'),
    }, async ({ key, token, purpose, timeoutMs, minNewMessages, quietMs }) => {
        try {
            // 必须走长轮询通道：全局 fetch（undici）有 300s headersTimeout，
            // 而沉睡前观察的预算就是 300s（见 agentApiLongPoll 的说明）。
            const data = await agentApiLongPoll('/api/socialV2/wait', {
                method: 'POST',
                body: JSON.stringify({ key, purpose, timeoutMs, minNewMessages, quietMs }),
                headers: { 'x-agent-token': token },
                timeoutMs: Math.min(725000, (Number(timeoutMs) || 30000) + Math.max(Number(quietMs) || 0, 10000) + 20000),
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return {
                content: [{ type: 'text', text: `等待失败：${error?.message ?? error}` }],
                isError: true,
            };
        }
    });
    server.tool('qq_report_feedback', '向控制台/管理端反馈 AI 遇到的问题、困惑或需要管理员介入的情况。', {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        level: z.enum(['info', 'warning', 'error']).optional().describe('反馈级别，默认 info'),
        message: z.string().describe('反馈内容'),
    }, async (args) => (await loadConversation()).qqReportFeedback(args, { agentApi, serializeModelData }));
    server.tool('qq_get_my_recent_messages', '查看自己最近发过的消息（只读），避免重复/保持人设。', {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        limit: z.number().optional().describe('最多返回条数，默认 10，最大 50'),
    }, async (args) => (await loadConversation()).qqGetMyRecentMessages(args, { agentApi, serializeModelData }));
    server.tool('qq_get_message_detail', '按 message_id / 本地 seq 查看单条消息的发送者、引用信息与完整原文（只读，含快照中 folded:true 自动折叠的长消息或公众号文章全文，最长返回 8000 字符；textTruncated=true 表示超过上限）。', {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        messageId: z
            .union([z.number(), z.string()])
            .describe('要查看的消息 id 或本地 seq（QQ 消息 id 可能为负数）'),
    }, async (args) => (await loadConversation()).qqGetMessageDetail(args, { agentApi, serializeModelData }));
}
function registerCommunity({ server, agentApi, serializeModelData }) {
    server.tool('qq_list_faces', '查询官方 QQ 原生黄豆小表情白名单（只读）：支持按情绪/名称/别名 query 或分类 category 检索，返回可在文本中直接穿插使用的 `[表情:名称]` 标签（单气泡最多 5 个，勿写 CQ 码）。', {
        key: z.string().describe('会话 key，格式 qq:group:群号 或 qq:private:QQ号'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        query: z.string().optional().describe('可选搜索词，如 doge / 捂脸 / 无语 / 开心 / 委屈'),
        category: z
            .string()
            .optional()
            .describe('可选分类：happy / playful / speechless / sad / angry / affection / gesture / daily'),
        limit: z.number().optional().describe('最多返回数量，默认 40，最大 150'),
    }, async (args) => (await loadConversation()).qqListFaces(args, { agentApi }));
    server.tool('qq_get_active_members', '查看最近活跃成员列表（只读），帮助判断话题参与者。', {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        limit: z.number().optional().describe('最多返回人数，默认 10，最大 20'),
    }, async (args) => (await loadConversation()).qqGetActiveMembers(args, { agentApi, serializeModelData }));
}
function registerMemoryWrites({ server, agentApi, serializeModelData }) {
    server.tool('qq_memory_append', '记录一条轻量记忆：activeTopic=进行中的话题；pendingThought=你想说但还没说的话；memberImpression=对某位群友的印象。记忆会持久化，并在后续唤醒/qq_get_prompt 中自动出现。', memoryAppendFields(z), async (args) => (await loadMemory()).qqMemoryAppend(args, { agentApi, serializeModelData }));
    server.tool('qq_memory_query', '查看当前会话的轻量记忆：进行中的话题、你想说但还没说的话、对群友的印象（只读）。', memoryQueryFields(z), async (args) => (await loadMemory()).qqMemoryQuery(args, { agentApi, serializeModelData }));
}
function registerMemoryDeletion({ server, agentApi, serializeModelData }) {
    server.tool('qq_memory_remove', '删除一条轻量记忆：activeTopic/pendingThought 用 content 匹配原文删除；memberImpression 用 target 参数指定群友名字删除。', memoryRemoveFields(z), async (args) => (await loadMemory()).qqMemoryRemove(args, { agentApi, serializeModelData }));
    server.tool('qq_memory_clear', '清空轻量记忆：不传 category 清空全部；传 activeTopic/pendingThought/memberImpression 只清空对应类别。', memoryClearFields(z), async (args) => (await loadMemory()).qqMemoryClear(args, { agentApi, serializeModelData }));
}
function registerBiliMessages({ server, agentApi, callerAuthHeaders, serializeModelData, unquoteJsonString, }) {
    server.tool('bili_get_dm_messages', '读取与主人（或白名单 B 站 UID）的最近 B 站私信聊天记录（只读，目标 UID 必须在控制台配置的白名单内）。', {
        mid: z.string().optional().describe('对方 B 站 UID；留空默认读取当前会话绑定好友或主人 UID'),
        limit: z.number().int().min(5).max(50).optional().describe('返回条数，默认 20'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌（见提示词【会话身份与令牌】）'),
    }, async (args) => (await loadBili()).biliGetDmMessages(args, { agentApi, serializeModelData, callerAuthHeaders }));
    server.tool('bili_send_dm', '向主人或白名单内的 B 站 UID 发送一条 B 站私信（支持纯文字、或附带表情包库中的 stickerId）。受控制台白名单与「允许发送 B 站私信」开关强制保护。', {
        toMid: z.string().optional().describe('收信人 B 站 UID；留空默认发送给当前会话绑定好友或主人 UID'),
        text: z.string().max(500).optional().describe('私信正文（单条不超过 500 字）'),
        stickerId: z.string().optional().describe('可选：附带一张表情包（来自 qq_list_stickers 的 id）'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌（见提示词【会话身份与令牌】）'),
    }, async (args) => (await loadBili()).biliSendDm(args, { agentApi, serializeModelData, callerAuthHeaders, unquoteJsonString }));
    server.tool('bili_reply_comment', '在 B 站视频或评论楼层下发表一条评论或二级回复（仅在控制台显式开启「允许发表公开 B 站评论/回复」且未超每日上限时可用）。', {
        bvid: z.string().optional().describe('视频 BV 号（如 BV1xx411c7mD）'),
        oid: z.string().optional().describe('评论区目标 oid（视频 aid 或动态 id；若给了 bvid 可省略）'),
        type: z.number().int().optional().describe('评论区类型：1 视频（默认），11 图文动态，17 文字动态'),
        root: z.string().optional().describe('二级回复必填：根评论 rpid'),
        parent: z.string().optional().describe('二级回复必填：被回复的目标评论 rpid'),
        message: z.string().min(1).max(1000).describe('评论或回复正文（纯文本，不要刷屏）'),
        stickerId: z.string().optional().describe('可选：附带一张表情包 id'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌（见提示词【会话身份与令牌】）'),
    }, async (args) => (await loadBili()).biliReplyComment(args, { agentApi, serializeModelData, callerAuthHeaders, unquoteJsonString }));
}
