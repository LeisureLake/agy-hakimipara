import { normalizeWakeFields } from './sensitive.js';
import { isAllowed, unquoteJsonString, privateToolScope, serviceAvailability, detectDefaultBiliAuthActive } from './onebot-mcp/runtime-config-and-http.js';
import { TOOL_CONFIG_FLAGS, registerAffection, registerVideoReader, registerAudioReader, registerStickerList, registerDesktopMemory, registerSharedMemory, } from './onebot-mcp/extended-agent-tools.js';
import { registerStickerImages, registerStickerCollect, registerTabletop, registerVoice, registerSelfImages, registerMusicRead, registerShare, registerRemote, } from './onebot-mcp/runtime-config-and-http.js';
import { evaluateRegistration } from './onebot-mcp/runtime-config-and-http.js';

import { publicToolFields } from './onebot-mcp/runtime-config-and-http.js';
function createAliasFolder(canonicalKey, resolveBoundKey) {
    function foldArgumentAliases(args, aliases, required = new Set()) {
        const next = { ...args };
        for (const [canonical, alternatives] of Object.entries(aliases)) {
            const supplied = [canonical, ...alternatives].filter((field) => args[field] !== undefined);
            if (!supplied.length) {
                if (required.has(canonical))
                    throw new Error(`缺少参数 ${canonical}（也可使用 ${alternatives.join('/')}）`);
                continue;
            }
            const comparable = (value) => (canonical === 'key' ? canonicalKey(value) || String(value) : JSON.stringify(value));
            if (supplied.some((field) => comparable(args[field]) !== comparable(args[supplied[0]]))) {
                throw new Error(`参数 ${canonical} 与其别名 ${alternatives.join('/')} 冲突，请只传一种写法`);
            }
            // prettier-ignore
            next[canonical] =
                canonical === 'key' ? (resolveBoundKey(args[supplied[0]]) || args[supplied[0]]) : args[supplied[0]];
            for (const field of alternatives)
                delete next[field];
        }
        return next;
    }
    return foldArgumentAliases;
}
// Public shape and canonical parsing must be compiled from the same declaration.
// Slim clients see a smaller schema but accepted aliases still go through strict parsing.
function compileToolContract(name, schema, slim, aliases, fold) {
    const { shape, required } = publicToolFields(name, schema, slim, aliases);
    const inputSchema = slim ? z.object(shape).passthrough() : z.object(shape).strict();
    const validator = slim ? z.object(schema).strict() : null;
    const toleratesExtraSessionKey = !Object.hasOwn(schema, 'key') && Object.hasOwn(schema, 'token');
    function decode(raw) {
        const args = fold(raw, aliases, required);
        if (toleratesExtraSessionKey)
            delete args.key;
        if (!validator)
            return args;
        const parsed = validator.safeParse(args);
        if (parsed.success)
            return parsed.data;
        const message = parsed.error.issues.map(i => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ');
        throw new Error(message || '参数校验失败');
    }
    return { inputSchema, decode };
}

import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
function guardedHandler(contract, authorize, execute) {
    return async (raw, ...tail) => {
        let args;
        try {
            args = contract.decode(raw);
        }
        catch (error) {
            return { content: [{ type: 'text', text: `参数错误：${error.message}` }], isError: true };
        }
        const denied = authorize(args);
        if (denied)
            return denied;
        return execute(args, ...tail);
    };
}
function createToolRegistry(sdk) {
    const registeredTools = new Map();
    function publish(name, description, contract, authorize, execute) {
        const guarded = guardedHandler(contract, authorize, execute);
        const registered = sdk.registerTool(name, { description, inputSchema: contract.inputSchema }, async (args, extra) => CallToolResultSchema.parse(await guarded(args, extra)));
        // A rejected SDK registration cannot replace the handler in the local registry.
        registeredTools.set(name, guarded);
        return registered;
    }
    return { registeredTools, publish };
}

import { registerBiliAndDouyinMcpTools, registerOneBotReadAndHistoryTools } from './onebot-mcp/read-and-history-tools.js';
// 安全版 QQ OneBot MCP server（stdio）。由 Antigravity CLI 隔离沙箱加载。
//
// 安全设计：
// - 只暴露聊天所需的**安全动作子集**（查状态/查群/查消息/发消息），
//   不暴露任何管理类动作（禁言、踢人、改群设置、文件上传下载等）。
// - 发送类工具强制校验白名单：目标群/私聊必须命中 config.json 的
//   allow.groups / allow.private，否则拒绝 —— agent 只能往被允许的地方发消息。
// - 所有调用走 OneBot HTTP API（httpUrl + accessToken）。
import { registerExtendedMediaTools, registerScheduleNcmAndAdminTools } from './onebot-mcp/extended-agent-tools.js';
import { createMcpRuntimeHttp, errorText } from './onebot-mcp/runtime-config-and-http.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
// 出站文本的敏感信息拦截**统一由桥接负责**（bridge.js 的 auditAndSend / 各发送端点的
// SENSITIVE_RE 校验）：所有 QQ 发送都经由桥接 HTTP API，因此 MCP 侧不再重复实现一遍。
// 这里 import 只用于「出站审计口径一致」的说明，不在 MCP 内做拦截——
// 在 MCP 里拦会连「安全拒绝理由」都拿不到，反而让模型无法把话说清楚。
import { serializeModelData, parseOutgoingMessages, readWatermark, markReadFields, wakeConfigFields, burstFields, pokeFields, reactionFields, recallFields, messageFields, } from './qq-model-view.js';
import { resolveDataDir } from './runtime-paths.js';
const ROOT = resolveDataDir();
// ── 会话绑定（SELF_KEY）──────────────────────────────────────────────────────
//
// 桥接为每个 QQ 会话派生一个 MCP 进程，spawn 时注入 `QQ_BRIDGE_SELF_KEY=<该会话 key>`。
// 这个值**不由模型决定**（模型既看不到也改不了），因此可以当作可信身份。
//
// 为什么必须有这道门：MCP 协议里没有「这次调用来自哪个会话」的字段，所有带 `key`
// 参数的工具本来只能按**模型给的 key** 去解析会话令牌 —— 模型（或被注入的群友文本）
// 只要把 key 换成别的群号，就能读到那个群的会话状态。有了 SELF_KEY，凡带 key 的调用
// 都先与它比对，不一致一律拒绝。
//
// 未注入 SELF_KEY 时（例如手动直跑本文件调试）**保持既有行为**，不因为缺少这个
// 环境变量而把整个 MCP 变成不可用 —— 那样会让部署升级变成一次硬故障。
const RAW_SELF_KEY_ENV = String(process.env.QQ_BRIDGE_SELF_KEY ?? '').trim();
const BOUND_AGENT_TOKEN_ENV = String(process.env.QQ_BRIDGE_AGENT_TOKEN ?? '').trim();
const RAW_MCP_PROFILE_ENV = String(process.env.QQ_MCP_PROFILE ?? '')
    .trim()
    .toLowerCase();
const RAW_MCP_CATEGORIES_ENV = String(process.env.QQ_MCP_ALLOWED_CATEGORIES ?? '').trim();
const RAW_MCP_HOST_ENV = String(process.env.QQ_MCP_HOST ?? '')
    .trim()
    .toLowerCase();
const SELF_KEY = canonicalKey(RAW_SELF_KEY_ENV) || '';
/** 所有「非当前会话」的拒绝共用同一句文案：不可区分，避免群号枚举 oracle。 */
const SELF_KEY_DENIAL = '该会话不可用';
/** 归一化会话 key（支持 qq:group / qq:private / bare group|private 与 wechat:group|private）。 */
function canonicalKey(value) {
    const s = String(value ?? '').trim();
    const qqMatch = /^(?:qq:)?(group|private):(\d{1,20})$/i.exec(s);
    if (qqMatch) {
        const id = Number(qqMatch[2]);
        if (!Number.isSafeInteger(id) || id <= 0)
            return '';
        return `${qqMatch[1].toLowerCase()}:${id}`;
    }
    const wxMatch = /^wechat:(group|private):(\d{1,20})$/i.exec(s);
    if (wxMatch) {
        const id = Number(wxMatch[2]);
        if (!Number.isSafeInteger(id) || id <= 0)
            return '';
        return `wechat:${wxMatch[1].toLowerCase()}:${id}`;
    }
    return '';
}
/**
 * 规范化发往桥接的会话 key，但完整保留 `qq:` / `wechat:` 平台前缀
 * （避免剥离 `qq:` 后导致桥接按 key 查不到带前缀会话或校验 agentToken 失败）。
 */
function preservePlatformKey(value) {
    const s = String(value ?? '').trim();
    const explicit = /^(qq|wechat):(group|private):(\d{1,20})$/i.exec(s);
    if (explicit) {
        const id = Number(explicit[3]);
        if (!Number.isSafeInteger(id) || id <= 0)
            return '';
        return `${explicit[1].toLowerCase()}:${explicit[2].toLowerCase()}:${id}`;
    }
    const bare = /^(group|private):(\d{1,20})$/i.exec(s);
    if (bare) {
        const id = Number(bare[2]);
        if (!Number.isSafeInteger(id) || id <= 0)
            return '';
        return `${bare[1].toLowerCase()}:${id}`;
    }
    const mBili = /^bili-dm:(\d{1,20})$/i.exec(s);
    if (mBili)
        return `bili-dm:${mBili[1]}`;
    return '';
}
const SELF_KEY_PRESERVED = preservePlatformKey(RAW_SELF_KEY_ENV) || '';
/**
 * 将合法会话 key 对齐到当前已绑定的 SELF_KEY 形态（例如在 qq:private:<id> 会话里
 * 模型若传了裸 private:<id>，自动补齐为 qq:private:<id> 再发往桥接，防止 403）。
 */
function resolveBoundKey(value) {
    const preserved = preservePlatformKey(value);
    if (!preserved)
        return '';
    if (SELF_KEY_PRESERVED && SELF_KEY && canonicalKey(preserved) === SELF_KEY) {
        return SELF_KEY_PRESERVED;
    }
    return preserved;
}
/**
 * 校验一次带 key 的调用是否指向当前会话。
 * 若显式注入了非 QQ 会话身份（如 B站唤醒会话 bili-dm:*），fail-closed 拦截所有 QQ 会话工具以防串台。
 * @returns {string} 拒绝理由；空串表示放行。
 */
function selfKeyGuard(key) {
    if (!RAW_SELF_KEY_ENV)
        return '';
    if (!SELF_KEY)
        return SELF_KEY_DENIAL;
    const canonical = canonicalKey(key);
    if (!canonical || canonical !== SELF_KEY)
        return SELF_KEY_DENIAL;
    return '';
}
function canonicalSharedMemoryKey(value) {
    const s = String(value ?? '').trim();
    const qq = canonicalKey(s);
    if (qq)
        return qq;
    const mBili = /^bili-dm:(\d{1,20})$/.exec(s);
    if (mBili)
        return `bili-dm:${mBili[1]}`;
    return '';
}
function sharedMemoryKeyGuard(key) {
    const target = canonicalSharedMemoryKey(key);
    if (!target)
        return SELF_KEY_DENIAL;
    if (!RAW_SELF_KEY_ENV)
        return '';
    const bound = canonicalSharedMemoryKey(RAW_SELF_KEY_ENV);
    if (!bound || bound !== target)
        return SELF_KEY_DENIAL;
    return '';
}
const mcpRuntimeHttp = createMcpRuntimeHttp({
    rootDir: ROOT,
    rawSelfKeyEnv: RAW_SELF_KEY_ENV,
    boundAgentTokenEnv: BOUND_AGENT_TOKEN_ENV,
});
const { getConfig, resolveOwnerWechatUidForMcp, getAccess, desktopOwnerHeaders, agentApi, agentApiLongPoll, onebot } = mcpRuntimeHttp;
const cfg = getConfig();
// 旧只读工具（qq_status 之外的 qq_list_groups / qq_get_group_members / qq_get_group_history）
// 没有会话令牌，因此**只能在封闭 agent（管理员私聊）里使用**。
//
// 这里用「确认是 closed-agent 才放行」的白名单写法，而不是「看到 reserved2 就拒绝」的黑名单写法：
// 桥接的 /api/status 在「带 agent 令牌」时返回的是最小状态对象（不含 mode 字段），
// 用 `status?.mode === 'reserved2'` 判断会得到 undefined ⇒ 黑名单判定为假 ⇒ 旧工具被放行，
// 等于在二代仿真模式下把白名单群名、群成员名单注入模型上下文。
async function legacyReadToolAllowed() {
    const status = await agentApi('/api/status');
    return String(status?.mode ?? '') === 'closed-agent';
}
const sdk = new McpServer({ name: 'onebot-safe', version: '5.0.3' });
const disabledTools = [];
// 别名必须同时出现在 schema 与规范化入口中，否则 Zod 会先把它丢弃。
// 只兼容已有的等价参数，不把消息里的空格解释成分条。
const TOOL_ARGUMENT_ALIASES = {
    qq_send_message: {
        key: ['target'],
        messages: ['message', 'text', 'content'],
        throughSeq: ['readThroughSeq'],
        replyToMessageId: ['replyTo'],
    },
    qq_get_message_detail: { key: ['target'], messageId: ['id', 'msgId', 'seq'] },
    qq_get_forward_msg: {
        key: ['target'],
        id: ['forwardId', 'messageId', 'msgId'],
        imageOffset: ['offset'],
        videoOffset: ['vOffset'],
        imageIndex: ['index'],
        sliceIndex: ['slice'],
    },
    qq_get_message_images: {
        key: ['target'],
        messageId: ['id', 'msgId', 'seq'],
        imageIndex: ['index'],
        sliceIndex: ['slice'],
    },
    wechat_pat: {
        key: ['target'],
        targetUserId: ['targetName', 'userId', 'uid', 'to'],
        throughSeq: ['readThroughSeq', 'seq'],
    },
    wechat_send_file: { key: ['target'], filePath: ['path', 'file'], throughSeq: ['readThroughSeq', 'seq'] },
    qq_get_message_video: { key: ['target'], messageId: ['id', 'msgId', 'seq'] },
    qq_extract_and_send_video: {
        key: ['target'],
        url: ['videoUrl', 'link', 'targetUrl'],
        replyToMessageId: ['replyTo'],
        throughSeq: ['readThroughSeq', 'seq'],
    },
    qq_send_bili_digest_forward: {
        key: ['targetKey'],
        target: ['url', 'bvid', 'videoUrl'],
        summary: ['digest', 'text', 'content'],
        replyToMessageId: ['replyTo'],
        throughSeq: ['readThroughSeq', 'seq'],
    },
    qq_get_message_audio: { key: ['target'], messageId: ['id', 'msgId', 'seq'] },
    qq_react_emoji: { key: ['target'], messageId: ['id', 'msgId', 'seq'] },
    qq_recall_message: { key: ['target'], messageId: ['id', 'msgId', 'seq'] },
    qq_send_poke: {
        key: ['target'],
        targetUserId: ['userId', 'qq', 'uid', 'to'],
        throughSeq: ['readThroughSeq', 'seq'],
    },
    qq_send_sticker: { key: ['target'], stickerId: ['id', 'emojiId'], replyToMessageId: ['replyTo'] },
    qq_mark_read: { key: ['target'], throughSeq: ['readThroughSeq', 'seq'] },
    qq_compose_music: {
        key: ['target'],
        replyText: ['comment', 'message', 'text'],
        throughSeq: ['readThroughSeq', 'seq'],
    },
    qq_search_history: { key: ['target'], query: ['q', 'keyword'] },
    qq_get_history_context: { key: ['target'], eventId: ['id'] },
    qq_slang_query: { key: ['target'], q: ['query', 'keyword'] },
    qq_shared_memory_list: { key: ['target'], keyword: ['query', 'q'] },
    qq_shared_memory_add: { key: ['target'], content: ['text', 'fact', 'memory'] },
    ncm_room_join: { input: ['url', 'link', 'inviteUrl', 'roomUrl', 'roomId', 'room_id', 'target', 'text'] },
};
const foldArgumentAliases = createAliasFolder(canonicalKey, resolveBoundKey);
function normalizeWakeArguments(config) {
    return normalizeWakeFields(config, foldArgumentAliases);
}
// 独立 MCP 客户端不加载账本或检索模块。协议测试会核对这里与账本的分类一致。
const SHARED_MEMORY_CATEGORIES = ['preference', 'event', 'note', 'group_fun', 'qzone'];
const SHARED_MEMORY_KEY_TOOLS = new Set(['qq_shared_memory_list', 'qq_shared_memory_add']);
const RAW_OWNER_QQ_FOR_MCP = cfg.ownerQQ != null && String(cfg.ownerQQ).trim() !== '' ? String(cfg.ownerQQ).trim() : '';
const RAW_OWNER_WX_FOR_MCP = resolveOwnerWechatUidForMcp(cfg);
const RAW_OWNER_BILI_MID = cfg.bilibili?.ownerMid != null && String(cfg.bilibili.ownerMid).trim() !== '' ? String(cfg.bilibili.ownerMid).trim() : '';
function isOwnerChatSelfKeyForMcp() {
    if (RAW_OWNER_QQ_FOR_MCP && SELF_KEY === `private:${RAW_OWNER_QQ_FOR_MCP}`)
        return true;
    const wxUid = RAW_OWNER_WX_FOR_MCP || resolveOwnerWechatUidForMcp(getConfig());
    return Boolean(wxUid && SELF_KEY === `wechat:private:${wxUid}`);
}
const { isPrivateBiliDouyinToolAllowedForSelfEnv, isOwnerProactiveToolAllowedForSelfEnv, enforcePrivateBiliDouyinSelfScope } = privateToolScope({
    RAW_SELF_KEY_ENV,
    RAW_OWNER_BILI_MID,
    RAW_OWNER_QQ_FOR_MCP,
    RAW_OWNER_WX_FOR_MCP,
    cfg,
    isOwnerChatSelfKeyForMcp,
});
const CLIENT_LS_SLIM_TOOL_DESCRIPTIONS = Object.freeze({
    qq_get_prompt: '按分块(role/config/memory/all)读取当前会话角色卡或配置（只读）。',
    qq_send_message: '发送一条或多条文字消息，可选顺带配表情包(stickerId)、引用(replyToMessageId)、点名(atUserId)、加减好感(affectionDelta)及标已读(throughSeq)一步收尾。',
    qq_mark_read: '将当前会话未读消息标记为已读（建议传 throughSeq=readThroughSeq）。',
    qq_set_wake_config: '调整当前会话潜水/活跃唤醒条件（triggers），传 throughSeq 可顺带标已读。',
    qq_get_unread_messages: '分页读取当前会话未读消息（不自动标已读）。',
    qq_get_recent_messages: '读取当前会话最近消息上下文（支持 offset 向前翻看）。',
    qq_search_history: '在当前会话历史聊天记录中按关键词、发言人或时间检索（命中后拿 id 作 eventId 传给 qq_get_history_context）。',
    qq_get_history_context: '按历史 eventId（兼容 id）或 QQ 快照 messageId 查看前后对话，或按 beforeId 向前翻页。',
    qq_get_message_detail: '按 messageId 或 seq 查看单条消息完整原文（含快照 folded:true 折叠长消息或公众号文章全文，最长 8000 字）及发送者、引用。',
    qq_get_group_members: '查询当前群成员列表（userId、昵称、群名片）。',
    qq_get_message_images: '查看消息图片或表情（imageIndex=1..N 放大单张；超长图传 sliceIndex=2..M 分段读）。',
    wechat_pat: '微信 4.x 发送拍一拍（可选 targetUserId、throughSeq 收尾）。',
    wechat_send_file: '向微信 4.x 发送受控目录本地文件/图片（支持 caption、throughSeq）。',
    qq_get_message_video: '【仅明确指向时调】提取消息视频落盘(≤14MB)供 read_file 观看（可选 saveNote 存看片笔记）。',
    qq_get_message_audio: '提取消息语音转写及音频 filePath（供 read_file 收听）。',
    qq_get_forward_msg: '读取合并转发记录与媒体（imageOffset/videoOffset 翻页，imageIndex 放大，sliceIndex 读长图）。',
    qq_list_stickers: '搜索或按分组查看可用表情包列表（返回 id 与备注）。',
    qq_list_faces: '按情绪或名称搜索官方 QQ 原生黄豆小表情白名单（返回 [表情:名称] 标签）。',
    qq_get_sticker_image: '查看指定收藏表情的原图画面。',
    qq_send_sticker: '单独发送一张表情包（stickerId 来自可用表情列表）。',
    qq_collect_sticker: '将群友消息图片(messageId)或网图(imageUrl)收藏入表情库。',
    qq_speak: '将自然口语短句合成为 QQ 语音条发出（支持阿里云百炼 DashScope / BreezeBlue / Fish Audio Drama 3 的 instructions 语气与 throughSeq 一步收尾）。',
    qq_send_self_image: '发送猫猫自己的形象照（仅在对方明确要看自拍/长相时调用）。',
    qq_send_generated_image: '发送本会话刚生成的图片。previewOnly=true 仅预览，不发送。',
    qq_send_web_image: '将公网 http(s) 图片链接发到当前会话（支持 fallbackUrl 与 caption）。',
    qq_extract_and_send_video: '解析微博/小红书/抖音/B站/X等外链视频并直发 MP4 到群聊（或 sendToChat=false 落盘≤14MB供 read_file 观看）。',
    qq_codex_generate_image: '按工作室设置画图或改图并发送。后台模式群聊可填 startMessage，queued=true 时立即收尾，成图自动发。',
    qq_send_poke: '发送 QQ 拍一拍（群聊传 targetUserId 填群友 QQ 号或群昵称，刚被拍也可省略回拍；传 throughSeq 可一步标已读收尾）。',
    qq_react_emoji: '对指定消息贴表情回应（如 76 赞、66 爱心、128077 👍）。',
    qq_recall_message: '撤回机器人自己刚发出的消息。',
    qq_adjust_affection: '独立调整会话成员好感度（不发文字仅潜水加减分时用）。',
    qq_slang_query: '查询当前群聊黑话与网络梗词典。',
    qq_shared_memory_list: '聊天会话专用（含主人私聊/群聊）：查询跨端共享记忆账本。',
    qq_shared_memory_add: '聊天会话专用（含主人私聊/群聊）：记录用户科普/纠错的新事实、主人事项或群聊趣事落盘（回复“记好了”前调用）。',
    qq_reminder_add: '设置持久化定时闹钟或每日提醒（daily/weekdays/once）。',
    qq_reminder_list: '查询当前会话已保存的定时闹钟列表。',
    qq_reminder_remove: '按 id 删除一条定时闹钟。',
    qq_schedule_view: '查看猫猫今日/明日/昨日的完整生活日程与穿搭安排。',
    qq_schedule_adjust: '临时调整猫猫今日/明日日程或穿搭。',
    qq_owner_proactive_control: '主人私聊专用：管理主动关怀与休眠。',
    ncm_room_join: '创建或加入网易云一起听房间（参数 input 传邀请链接或 roomId，留空为自建房）。',
    bili_get_user_dynamics: '只读查询 B 站用户近期动态（必传 token，无需传 key）。',
    bili_read_dynamic_comments: '只读查询 B 站动态评论及楼中楼（必传 token，无需传 key）。',
    bili_read_video: '【仅明确指向时调】解析 B 站视频/小程序落盘 720P mp4(≤14MB)供 read_file 观看（必传 token，无需传 key；可选 saveNote）。',
    bili_search_videos: '按关键词搜索 B 站视频列表（必传 token，无需传 key）。',
    qq_send_bili_digest_forward: '将 B 站视频链接、MP4 文件与省流总结打包成合并转发聊天记录发送到当前会话（支持 throughSeq 一步收尾）。',
    music_listen: '解析歌曲，必要时用 read_file 读取返回的音频（必传 token，无需传 key）。',
    music_search: '搜索歌曲（必传 token，无需传 key）。',
    qq_share_music: '搜歌并向当前会话发送歌曲链接或音乐分享卡片（支持 comment 与 throughSeq）。',
    qq_compose_music: '向 AI 编曲工坊提交结构化乐谱 JSON 后台编译 MIDI 并渲染音频发回当前会话（免角色卡、防聊天刷屏截断）。',
    desktop_hakimi_memory_list: '【仅限IDE编程窗口·聊天会话禁调】无会话key时读共享记忆（聊天请调qq_shared_memory_list）。',
    desktop_hakimi_memory_add: '【仅限IDE编程窗口·聊天会话禁调】无会话key时写共享记忆（聊天请调qq_shared_memory_add）。',
    desktop_hakimi_memory_delete: '【仅限IDE编程窗口·聊天会话禁调】按id删除跨端共享记忆。',
    qq_remote_task: '【/agy 远程任务专用】凭 taskToken 向管理员手机发起秒级拍板(ask_owner)、跨会话查消息或通知。',
    qq_group_admin: '执行受限群管动作（mute=禁言/unmute=解禁/kick=踢人/set_card=改群名片，受三维权限矩阵与主人保护硬门控）。',
    qq_roll_dice: '调用跑团真随机掷骰引擎（1d100/3d6+2/b1/p1），支持 CoC7 成功等级判定、暗骰(hidden)与公屏广播(announce)。',
    qq_trpg_sheet: '管理当前群聊跑团人物卡、战斗先攻顺位推进(init_next)与海豹牌堆抽取(draw_deck)。',
});
export function detectDefaultNcmActive(c = cfg, root = ROOT) {
    if (c?.ncm?.enabled === false)
        return false;
    if (c?.ncm?.exposeInClientLs === true)
        return true;
    try {
        // 日志、听感缓存或历史房间落盘不代表当前已登录。
        const saved = JSON.parse(fs.readFileSync(path.join(root, 'state', 'ncm-together.json'), 'utf8'));
        return Boolean(String(saved?.cookie || '').trim() && saved?.account && typeof saved.account === 'object');
    }
    catch {
        return false;
    }
}
const { detectDefaultDouyinActive, detectDefaultGroupAdminActive, detectDefaultQzoneActive, detectDefaultComposerActive, detectDefaultRemoteTaskActive } = serviceAvailability(cfg, ROOT);
const BOOT_DOUYIN_ACTIVE = detectDefaultDouyinActive(cfg);
const BOOT_BILI_AUTH_ACTIVE = detectDefaultBiliAuthActive(cfg, ROOT);
const BOOT_NCM_ACTIVE = detectDefaultNcmActive(cfg);
const BOOT_REMOTE_TASK_ACTIVE = detectDefaultRemoteTaskActive(cfg);
const BOOT_GROUP_ADMIN_ACTIVE = detectDefaultGroupAdminActive();
const BOOT_QZONE_ACTIVE = detectDefaultQzoneActive(cfg);
const BOOT_COMPOSER_ACTIVE = detectDefaultComposerActive();
const BOOT_WHALE_WECHAT_ACTIVE = Boolean(cfg?.wechat?.whaleWebhook?.enabled === true);
export function resolveMcpToolRegistrationPolicy(name, { selfKey = SELF_KEY, mcpProfile = RAW_MCP_PROFILE_ENV, mcpHost = RAW_MCP_HOST_ENV, allowedCategories = RAW_MCP_CATEGORIES_ENV, scopedReadOnlyMcp = cfg.socialV2?.fastPath?.scopedReadOnlyMcp, clientLsSlimMcp = cfg.socialV2?.fastPath?.clientLsSlimMcp, preSleepWaitEnabled = cfg.socialV2?.wake?.preSleepWaitEnabled === true, trpgEnabled = cfg.socialV2?.trpg?.enabled === true, douyinActive = BOOT_DOUYIN_ACTIVE, biliEnabled = cfg.bilibili?.enabled !== false, biliAuthActive = BOOT_BILI_AUTH_ACTIVE, ncmEnabled = cfg.ncm?.enabled !== false, ncmActive = BOOT_NCM_ACTIVE, remoteTaskActive = BOOT_REMOTE_TASK_ACTIVE, groupAdminActive = BOOT_GROUP_ADMIN_ACTIVE, qzoneActive = BOOT_QZONE_ACTIVE, qqFaceEnabled = cfg.socialV2?.qqFace?.enabled === true, qqFaceExposeInClientLs = cfg.socialV2?.qqFace?.exposeInClientLs === true, allowNativeFace = cfg.qq?.allowNativeFace !== false, composerActive = BOOT_COMPOSER_ACTIVE, whaleWechatActive = BOOT_WHALE_WECHAT_ACTIVE, } = {}) {
    return evaluateRegistration(name, canonicalKey, {
        selfKey,
        mcpProfile,
        mcpHost,
        allowedCategories,
        scopedReadOnlyMcp,
        clientLsSlimMcp,
        preSleepWaitEnabled,
        trpgEnabled,
        douyinActive,
        biliEnabled,
        biliAuthActive,
        ncmEnabled,
        ncmActive,
        remoteTaskActive,
        groupAdminActive,
        qzoneActive,
        qqFaceEnabled,
        qqFaceExposeInClientLs,
        allowNativeFace,
        composerActive,
        whaleWechatActive,
    });
}
function registrationScope(name) {
    const flag = TOOL_CONFIG_FLAGS[name];
    if (flag && cfg.socialV2?.tools?.[flag] === false) {
        disabledTools.push(`${name}(${flag})`);
        return undefined;
    }
    if (!isPrivateBiliDouyinToolAllowedForSelfEnv(name) || !isOwnerProactiveToolAllowedForSelfEnv(name)) {
        disabledTools.push(`${name}(roleRestricted)`);
        return undefined;
    }
    const scopePolicy = resolveMcpToolRegistrationPolicy(name);
    if (!scopePolicy.allowed) {
        disabledTools.push(`${name}(${scopePolicy.reason})`);
        return undefined;
    }
    return scopePolicy;
}
const registry = createToolRegistry(sdk);
export const registeredTools = registry.registeredTools;
const server = sdk;
{
    server.tool = ((name, ...rest) => {
        const scopePolicy = registrationScope(name);
        if (!scopePolicy)
            return undefined; // ── 会话绑定闸门（SELF_KEY）──────────────────────────────────────────────
        //
        // 在**统一注册点**包一层，而不是逐个改 31 个带 key 的工具 —— 逐改容易漏
        // （新增工具时忘了加），而这里是所有工具必经之路。
        //
        // 判据是「参数表里**声明**了 key」，不是「运行时 arguments 里有没有 key」：
        // 声明才是工具的身份，运行时 arguments 是模型可控的 —— 用它来判断
        // 「该不该校验」等于让攻击者自己选考卷。
        const declared = rest[1];
        // MCP SDK 先校验入参，再进入 guarded。只为有确定会话目标的工具按进程绑定调整
        // 输入契约，不能用 .default(令牌)，否则 tools/list 会暴露它。无 key 的群管工具不适用。
        const sessionTokenRequired = (name.startsWith('qq_') || name.startsWith('wechat_')) &&
            declared?.token &&
            !declared.token.isOptional() &&
            ((declared.key && !declared.key.isOptional()) || (name === 'qq_send_burst' && declared.groupId && !declared.groupId.isOptional()));
        const boundTargetKey = SHARED_MEMORY_KEY_TOOLS.has(name) ? canonicalSharedMemoryKey(RAW_SELF_KEY_ENV) : SELF_KEY;
        const canUseBinding = Boolean(sessionTokenRequired && boundTargetKey && BOUND_AGENT_TOKEN_ENV && (name !== 'qq_send_burst' || SELF_KEY.startsWith('group:')));
        // These optional media tools already inherit the bound identity in agentApi.
        // Advertise that existing behavior without changing validation or authorization.
        const boundMediaDescription = Boolean(boundTargetKey && BOUND_AGENT_TOKEN_ENV && ['qq_get_message_images', 'qq_get_message_video', 'qq_get_message_audio'].includes(name));
        const schema = canUseBinding
            ? { ...declared, token: declared.token.optional().describe('可省略，使用当前会话绑定的令牌') }
            : boundMediaDescription
                ? { ...declared, token: declared.token.describe('可省略，使用当前会话绑定的令牌') }
                : declared;
        const handler = rest[2];
        const isClientLsSlim = scopePolicy.profile === 'client_ls_slim';
        const aliases = TOOL_ARGUMENT_ALIASES[name] || {};
        const contract = compileToolContract(name, schema, isClientLsSlim, aliases, foldArgumentAliases);
        const authorize = (canonicalArgs) => {
            // NCM keys are optional on an authenticated bound CLI process. Fill
            // only an omitted key from the process binding, never a mismatched key.
            if (name.startsWith('ncm_') && SELF_KEY_PRESERVED && BOUND_AGENT_TOKEN_ENV && (canonicalArgs.key === undefined || canonicalArgs.key === '')) {
                canonicalArgs.key = SELF_KEY_PRESERVED;
            }
            if (SHARED_MEMORY_KEY_TOOLS.has(name)) {
                const denial = sharedMemoryKeyGuard(canonicalArgs?.key);
                if (denial)
                    return { content: [{ type: 'text', text: denial }], isError: true };
            }
            else if (Object.prototype.hasOwnProperty.call(schema, 'key')) {
                const denial = selfKeyGuard(canonicalArgs?.key);
                if (denial) {
                    return { content: [{ type: 'text', text: denial }], isError: true };
                }
            }
            else if (Object.prototype.hasOwnProperty.call(schema, 'groupId')) {
                const denial = selfKeyGuard(`group:${canonicalArgs?.groupId ?? ''}`);
                if (denial)
                    return { content: [{ type: 'text', text: denial }], isError: true };
            }
            else if (name === 'qq_send_private_message' && Object.prototype.hasOwnProperty.call(schema, 'userId')) {
                const denial = selfKeyGuard(`private:${canonicalArgs?.userId ?? ''}`);
                if (denial)
                    return { content: [{ type: 'text', text: denial }], isError: true };
            }
            const biliScopeDenial = enforcePrivateBiliDouyinSelfScope(name, canonicalArgs);
            if (biliScopeDenial) {
                return { content: [{ type: 'text', text: biliScopeDenial }], isError: true };
            }
            // 别名、精简模式二次校验和当前会话校验均已通过。显式非空令牌仍由桥接鉴权，
            // 不用绑定值覆盖错误或过期的令牌，也不修改模型传来的原始参数。
            if (sessionTokenRequired) {
                const supplied = canonicalArgs.token;
                if (supplied !== undefined && typeof supplied !== 'string') {
                    return { content: [{ type: 'text', text: '会话令牌格式无效' }], isError: true };
                }
                const token = supplied?.trim() || (canUseBinding ? BOUND_AGENT_TOKEN_ENV : '');
                if (!token)
                    return { content: [{ type: 'text', text: '缺少当前会话令牌' }], isError: true };
                canonicalArgs.token = token;
                if (canUseBinding && declared.key && SELF_KEY_PRESERVED)
                    canonicalArgs.key = SELF_KEY_PRESERVED;
            }
            else if (boundMediaDescription && declared.key && SELF_KEY_PRESERVED) {
                canonicalArgs.key = SELF_KEY_PRESERVED;
            }
            return undefined;
        };
        const baseDesc = isClientLsSlim && CLIENT_LS_SLIM_TOOL_DESCRIPTIONS[name] ? CLIENT_LS_SLIM_TOOL_DESCRIPTIONS[name] : rest[0];
        const effectiveDesc = boundMediaDescription
            ? String(baseDesc).replace('二代模式下必须携带会话令牌。', '') + ' 当前会话身份已由 CLI 绑定，无需填写 token。'
            : baseDesc;
        return registry.publish(name, effectiveDesc, contract, authorize, handler);
    });
}
registerOneBotReadAndHistoryTools({
    server,
    ROOT,
    getAccess,
    agentApi,
    agentApiLongPoll,
    onebot,
    isAllowed,
    unquoteJsonString,
    legacyReadToolAllowed,
    serializeModelData,
    errorText,
    TOOL_CONFIG_FLAGS,
});
const services = {
    server,
    cfg,
    agentApi,
    serializeModelData,
    normalizeWakeArguments,
    errorText,
    getConfig,
    resolveBoundKey,
    canonicalKey,
    RAW_SELF_KEY_ENV,
};
registerSessionTools(services);
registerBurst(services);
registerMessage(services);
registerAffection(services);
registerActions(services);
if (cfg.socialV2?.tools?.getImages !== false) {
    server.tool('qq_get_message_images', '获取指定消息中的图片/表情，并直接以图像内容返回给模型（视觉模型可“看懂”）。当消息文本里出现 [图片]、[表情] 或 hasMedia=true 时调用。支持一条消息里的多张图片/表情（多图会自动按总体积预算紧凑压缩防落盘；若多图中某张小字细节需放大细看，可传 imageIndex=1..N 单独高清查看第 N 张）。**超长图（聊天记录/网页长截图，长宽比 > 3）会自动按 80~120px 防截字重叠切为多段**：首次调用自动高清返回第 1 段并标注总段数 `sliceCount`，继续往下阅读请传 `sliceIndex=2..sliceCount` 分页获取后续高清切片，切勿把第 1 段当成整张图或强行脑补。动图是单张连续画面，按从左到右、从上到下的时间顺序理解，回复与备注禁止提及六格、几格、拼图、网格或抽帧。', {
        key: z.string().describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        messageId: z.union([z.number(), z.string()]).describe('要查看的消息 id（QQ 消息 id 可为负数；二代也可用本地 seq）'),
        imageIndex: z
            .number()
            .int()
            .min(0)
            .max(20)
            .optional()
            .describe('可选：当一条消息含多张图且某张细节字太小时，传 1..N 单独放大查看第 N 张高清图；不传默认一次返回全部图片'),
        sliceIndex: z
            .number()
            .int()
            .min(1)
            .max(40)
            .optional()
            .describe('可选：当图片为超长截图（isLongImage=true）时，传 1..sliceCount 按段高清分页阅读（首次调用默认返回第 1 段，继续往下看传 2、3…）'),
        token: z.string().optional().describe('二代会话令牌（reserved2 下必填，见唤醒提示中的【会话令牌】）'),
    }, async ({ key, messageId, imageIndex, sliceIndex, token }) => {
        try {
            const q = new URLSearchParams({ key, messageId: String(messageId) });
            if (imageIndex !== undefined && imageIndex !== null)
                q.set('imageIndex', String(imageIndex));
            if (sliceIndex !== undefined && sliceIndex !== null)
                q.set('sliceIndex', String(sliceIndex));
            const data = await agentApi(`/api/images/message?${q.toString()}`, {
                headers: token ? { 'x-agent-token': token } : {},
                timeoutMs: 180000,
            });
            const images = Array.isArray(data?.images) ? data.images : [];
            if (!images.length) {
                return {
                    content: [{ type: 'text', text: `消息 ${messageId} 没有可返回的图片/表情：${data?.note || '未找到'}` }],
                };
            }
            const content = [];
            const textParts = [];
            for (const img of images) {
                const available = img?.data && img?.mimeType;
                const label = img?.kind === 'face' ? '表情' : '图片';
                const detail = img?.text ? ' ' + img.text : available ? '' : '（获取失败）';
                textParts.push(`[${label}${img?.index ?? ''}${detail}]`);
                if (available)
                    content.push({ type: 'image', mimeType: img.mimeType, data: img.data });
            }
            if (data?.selfReferenceImage?.data && data?.selfReferenceImage?.mimeType) {
                content.push({
                    type: 'image',
                    mimeType: data.selfReferenceImage.mimeType,
                    data: data.selfReferenceImage.data,
                });
            }
            if (textParts.length) {
                const validImageCount = images.filter((img) => img?.data && img?.mimeType).length;
                const zoomNote = Number(data?.totalImages) > 1 && !data?.selectedIndex
                    ? `\n（注：本条共 ${data?.totalImages} 张图，已按内联防落盘预算紧凑压缩；若某张图中文字细节看不清，可单独调 qq_get_message_images 传 imageIndex=1..${data?.totalImages} 放大重看该张）`
                    : '';
                const longHints = images
                    .filter((img) => img?.isLongImage === true)
                    .map((img) => {
                    const sz = img.originalSize ? `${img.originalSize.width}×${img.originalSize.height}` : '超长比例';
                    if (img.hasMoreSlices && img.nextSliceIndex) {
                        const idxArg = Number(data?.totalImages) > 1 ? `, imageIndex=${img.index || 1}` : '';
                        return `【超长图分段高清阅读（图片${img.index || 1}：当前第 ${img.sliceIndex}/${img.sliceCount} 段，原图 ${sz}）】为避免超长截图等比压成模糊条形码，已按 ${img.sliceOverlapPx || 100}px 防截字重叠高清裁出第 ${img.sliceIndex} 段（${img.sliceRange?.startPx ?? 0}~${img.sliceRange?.endPx ?? '?'}px）；**后续还有第 ${img.nextSliceIndex}~${img.sliceCount} 段内容尚未查看**，切勿把当前单段当成整张图或脑补未读内容，继续往下看请调用 qq_get_message_images(key=${JSON.stringify(key)}, messageId=${JSON.stringify(String(messageId))}${idxArg}, sliceIndex=${img.nextSliceIndex})！`;
                    }
                    return `【超长图分段高清阅读（图片${img.index || 1}：已达末段 第 ${img.sliceIndex || img.sliceCount}/${img.sliceCount} 段，原图 ${sz}）】已读至长图底部（${img.sliceRange?.startPx ?? '?'}~${img.sliceRange?.endPx ?? '?'}px）。`;
                });
                const longHintBlock = longHints.length ? `\n\n${longHints.join('\n')}` : '';
                let headerText = `消息 ${messageId} 的媒体内容（${images.length}${Number(data?.totalImages) > images.length ? '/' + data?.totalImages : ''} 项）：\n${textParts.join('\n')}${zoomNote}${longHintBlock}`;
                if (data?.selfReferenceImage?.data) {
                    const idxHint = validImageCount > 0
                        ? `（若宿主落盘为 media_*，前 ${validImageCount} 张 media_0${validImageCount > 1 ? `..media_${validImageCount - 1}` : ''} 为消息图，最后一张 media_${validImageCount} 是你本人对照图）`
                        : '';
                    headerText += `\n\n【本人设定对照】最后一张是你本人的形象设定图（本会话仅附带一次，零重复消耗）${idxHint}，若群友发的图与你高度相似请直接自然认出。`;
                }
                if (validImageCount > 0) {
                    headerText +=
                        '\n\n【读图必检】若本工具返回末尾出现 `[Resource offloaded to .../media_*]`，说明客户端已将图片暂存至当前会话 brain 目录、你此刻尚未看到任何画面像素——该会话内 `media_*` 路径已由安全守卫免弹窗预授权（不属于越权读取本机文件），请立即对消息图片的 `media_*` 路径调用 `read_file` 看图（多图也可改调 `qq_get_message_images` 传 `imageIndex=1..N` 逐张单图内联查看）；严禁因顾虑文件规则而放弃看图或凭历史记忆盲猜画面！';
                }
                if (Array.isArray(data?.latestUnread) && data.latestUnread.length > 0) {
                    const unreadLines = data.latestUnread.map((u) => `[seq=${u.seq ?? '?'}] ${u.sender || '群友'}: ${u.text || ''}`).join('\n');
                    const seqVal = data.readThroughSeq ?? '?';
                    const replyHint = /(?:^|:)group:/i.test(String(key || ''))
                        ? `看完图后请按本轮发消息规矩回复（零写省流模式直接输出 <cat-reply seq="${seqVal}">回复内容</cat-reply>，严禁调用 qq_send_message；非零写模式可带 throughSeq=${seqVal} 回复），无需再调 qq_get_unread_messages。`
                        : `看完图后可直接输出 <cat-reply seq="${seqVal}">回复内容</cat-reply> 或按本轮发消息规矩带 throughSeq=${seqVal} 回复收尾，无需再调 qq_get_unread_messages。`;
                    headerText += `\n\n【顺带最新未读 (${data.unreadCount ?? data.latestUnread.length} 条, readThroughSeq=${seqVal})】\n${unreadLines}\n${replyHint}`;
                }
                content.unshift({ type: 'text', text: headerText });
            }
            return { content };
        }
        catch (error) {
            return {
                content: [{ type: 'text', text: `获取图片失败：${error?.message ?? error}` }],
                isError: true,
            };
        }
    });
    registerVideoReader(services);
    registerAudioReader(services);
}
registerStickerList(services);
registerStickerImages(services);
registerStickerCollect(services);
if (cfg.socialV2?.tools?.sendVoice !== false) {
    server.tool('qq_speak', '把一句自然口语合成为 QQ 语音条直接发到当前会话（默认使用内置免费 Edge-TTS；传入 throughSeq 可一步完成发语音并标已读收尾；可选传入 instructions 自然语言语气/情绪表演指令，供阿里云百炼 DashScope / BreezeBlue / Fish Audio Drama 3 等表现力引擎按语境演绎）。适合问候、表达惊讶、玩梗、安慰或对方要求发语音时偶尔使用；请写 10~45 字口语短句，不要写圆括号舞台动作或表情符号（Fish Audio Drama 3 模式下支持 [笑] 等方括号动作与 <whisper>...</whisper> 标签），也不要每轮刷屏。', {
        key: z.string().describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
        text: z
            .string()
            .min(1)
            .max(300)
            .describe('要念成语音的口语短句（10~45 字自然口语；Fish Audio Drama 3 模式支持内联 [笑] 或 <whisper>...</whisper>）'),
        instructions: z
            .string()
            .max(300)
            .optional()
            .describe('可选：自然语言语气/情绪表演指令（如“傲娇又懒洋洋地吐槽”、“略带惊讶，语调上扬”），供阿里云百炼 DashScope / BreezeBlue / Fish Audio Drama 3 等支持表演指令的引擎使用；不传则沿用控制台默认设置'),
        throughSeq: z.number().int().positive().optional().describe('可选：顺手把该 seq 及之前的未读标为已读（一步收尾）'),
    }, async ({ key, token, text, instructions, throughSeq }) => {
        try {
            const inst = typeof instructions === 'string' ? instructions.trim() : '';
            const data = await agentApi('/api/socialV2/speak', {
                method: 'POST',
                body: JSON.stringify({ key, text, ...(inst ? { instructions: inst } : {}), throughSeq, token }),
                headers: { 'x-agent-token': token },
                timeoutMs: 120000,
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return {
                content: [{ type: 'text', text: `语音合成发送失败：${error?.message ?? error}` }],
                isError: true,
            };
        }
    });
}
registerTabletop(services);
registerVoice(services);
registerSelfImages(services);
registerExtendedMediaTools({ server, cfg, agentApi, agentApiLongPoll, errorText, serializeModelData });
registerBiliAndDouyinMcpTools({
    server,
    agentApi,
    agentApiLongPoll,
    desktopOwnerHeaders,
    serializeModelData,
    errorText,
    unquoteJsonString,
});
// ── 跨端共享记忆工具集（桌面客户端专属全权限工具 + 猫猫会话受限工具） ──────────
// 纵深防御：若当前 MCP 进程由聊天沙箱注入了 QQ_BRIDGE_SELF_KEY 或 QQ_BRIDGE_AGENT_TOKEN，物理跳过注册 desktop_* 工具！
const memory = {
    server,
    agentApi,
    serializeModelData,
    RAW_SELF_KEY_ENV,
    BOUND_AGENT_TOKEN_ENV,
    SELF_KEY_DENIAL,
    SHARED_MEMORY_CATEGORIES,
    desktopOwnerHeaders,
    sharedMemoryKeyGuard,
    resolveBoundKey,
    canonicalSharedMemoryKey,
};
registerDesktopMemory(memory);
registerSharedMemory(memory);
if (cfg.socialV2?.tools?.music !== false) {
    registerMusicRead(services);
    registerShare(services);
}
registerRemote(services);
registerScheduleNcmAndAdminTools({
    server,
    cfg,
    getConfig,
    agentApi,
    desktopOwnerHeaders,
    serializeModelData,
    RAW_SELF_KEY_ENV,
    SELF_KEY,
    SELF_KEY_DENIAL,
    canonicalKey,
    resolveBoundKey,
    isOwnerChatSelfKeyForMcp,
    detectDefaultGroupAdminActive,
});
const IS_MAIN = (() => {
    if (!process.argv[1])
        return false;
    const selfPath = fileURLToPath(import.meta.url);
    if (path.resolve(process.argv[1]) === selfPath)
        return true;
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(selfPath);
    }
    catch {
        return false;
    }
})();
// Only installed by a dedicated stdio entry. Keep live peers intact even when they
// share a parent or are quiet. The SDK listens for data/errors, but not EOF.
function closeOnStdioEnd(server) {
    const input = process.stdin;
    const shutdown = () => {
        input.off('end', shutdown);
        input.off('close', shutdown);
        // Allow in-flight cleanup to drain normally. Fence orphaned handles in this child only.
        setTimeout(() => process.exit(process.exitCode ?? 0), 2500).unref();
        void server.close().catch(() => { process.exitCode = 1; });
    };
    if (input.readableEnded || input.destroyed)
        return shutdown();
    input.once('end', shutdown);
    input.once('close', shutdown);
}

if (IS_MAIN) {
    await sdk.connect(new StdioServerTransport());
    closeOnStdioEnd(sdk);
}
import { fallbackChannel } from './runtime-paths.js';
const parseMessages = (messages) => parseOutgoingMessages(messages, () => fallbackChannel.publish('mcp-onebot-safe:lookup:parse'));
async function postMessage({ agentApi, serializeModelData }, endpoint, token, label, buildBody, timeoutMs) {
    try {
        const data = await agentApi(endpoint, {
            method: 'POST',
            body: JSON.stringify(buildBody()),
            headers: { 'x-agent-token': token },
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return { content: [{ type: 'text', text: label + '：' + (error?.message ?? error) }], isError: true };
    }
}
function registerSessionTools(services) {
    const { server, normalizeWakeArguments } = services;
    server.tool('qq_mark_read', '将指定会话已查看的未读消息标记为已读。throughSeq 使用最近读取结果的 readThroughSeq，避免清除读取后才到达的新消息；省略 throughSeq 会按旧行为清空当前全部未读，因此推荐始终带上水位。注意：每次设置潜水/下一次唤醒前，桥接要求先用 qq_wait_for_messages(timeoutMs=300000) 完成一次沉睡前观察：5 分钟内没人说话可 mark_read 收尾沉睡；期间有人发新消息则先查看 newMessages，判断不需要你参与也可直接 mark_read 收尾；若你参与了回复，则下次想睡需重新等待观察窗口。', markReadFields(z), ({ key, token, throughSeq }) => postMessage(services, '/api/socialV2/mark-read', token, '标记已读失败', () => ({ key, throughSeq })));
    server.tool('qq_set_wake_config', '设置指定会话的二代唤醒条件（仅支持无限潜水 + 条件触发，已移除有限定时自唤醒闹钟）：可配置 mode（diving/active）与触发条件（@、名字、关键词、提问、拍一拍、概率、anyMessage、指定成员 speakerIds）。若同时传入 throughSeq 可一步完成标已读收尾；普通回复优先直接用 qq_send_message(throughSeq=...) 一步收尾，无需额外调用本工具。', wakeConfigFields(z), ({ key, token, config, throughSeq }) => postMessage(services, '/api/socialV2/wake-config', token, '设置唤醒配置失败', () => ({
        key,
        config: normalizeWakeArguments(config),
        throughSeq,
    })));
}
function registerBurst(services) {
    const { server } = services;
    server.tool('qq_send_burst', '在指定 QQ 群分多条发送消息（二代仿真模式专用），桥接会按真人化随机间隔发送。暂不支持引用，需要引用请用 qq_reply。注意：数组里的每个字符串就是一条 QQ 消息，字符串内部不要用空格分隔中文短句，需要多条请用数组元素；每条消息要读起来完整，不要把同一句话拆到两条里。', burstFields(z), ({ groupId, token, messages }) => postMessage(services, '/api/socialV2/send-burst', token, '分条发送失败', () => ({ key: 'group:' + groupId, messages: parseMessages(messages) }), 300000));
}
function registerMessage(services) {
    const { server } = services;
    server.tool('qq_send_message', '统一发送工具（强烈推荐一步到位用法）：可发一条或多条文字，同时可顺带传 stickerId 配发一张独立气泡表情包，并传 throughSeq（快照里的 readThroughSeq）一步完成已读收尾（无需再额外调用 qq_send_sticker 与 qq_mark_read，大幅节省回合步数）。二代仿真模式专用。注意：字符串=一条消息，数组=多条消息；每个字符串内部不要用空格分隔中文短句；只有指向非最新消息时才需传 replyToMessageId 引用。', messageFields(z), (input) => postMessage(services, '/api/socialV2/send-message', input.token, '发送失败', () => {
        const { key, messages, throughSeq, stickerId, kaomoji, replyToMessageId, atUserId, gapMode, gapMs, gaps, affectionTrustDelta, affectionIntimacyDelta, affectionReason, affectionTarget, affectionFriendlyBanter, affectionEmotionTag, affectionEmotionLabel, affectionMilestone, } = input;
        return {
            key,
            messages: parseMessages(messages),
            ...readWatermark(throughSeq),
            ...(stickerId ? { stickerId: String(stickerId).trim() } : {}),
            ...(kaomoji ? { kaomoji: String(kaomoji).trim() } : {}),
            replyToMessageId,
            atUserId: atUserId ?? null,
            gapMode,
            gapMs,
            gaps,
            ...(input.affectionDelta !== undefined ? { affectionDelta: input.affectionDelta } : {}),
            ...(affectionTrustDelta !== undefined ? { affectionTrustDelta } : {}),
            ...(affectionIntimacyDelta !== undefined ? { affectionIntimacyDelta } : {}),
            ...(affectionReason ? { affectionReason: String(affectionReason).trim() } : {}),
            ...(affectionTarget ? { affectionTarget: String(affectionTarget).trim() } : {}),
            ...(affectionFriendlyBanter !== undefined ? { affectionFriendlyBanter: Boolean(affectionFriendlyBanter) } : {}),
            ...(affectionEmotionTag ? { affectionEmotionTag: String(affectionEmotionTag).trim() } : {}),
            ...(affectionEmotionLabel ? { affectionEmotionLabel: String(affectionEmotionLabel).trim() } : {}),
            ...(affectionMilestone ? { affectionMilestone: String(affectionMilestone).trim() } : {}),
        };
    }, 300000));
}
function registerActions(services) {
    const { cfg, server } = services;
    if (cfg.socialV2?.tools?.sendPoke !== false) {
        server.tool('qq_send_poke', '发送 QQ 拍一拍（群聊/私聊）。适合用“戳一下”代替一句废话、提醒对方、自然回应别人的拍一拍，或偶尔主动戳一下正在聊的人/熟人——这样更拟真；但别频繁，真人不会一直戳人。群聊可传 targetUserId（填群友 QQ 号或群内昵称，刚被某人拍了也可省略自动回拍；不确定 QQ 号也可调 qq_get_group_members）；私聊可不传 targetUserId。单拍不说话时可顺带传 throughSeq（快照 readThroughSeq）一步完成已读收尾。', pokeFields(z), ({ key, token, targetUserId, throughSeq }) => postMessage(services, '/api/socialV2/send-poke', token, '拍一拍失败', () => ({ key, targetUserId: targetUserId != null ? String(targetUserId) : '', ...readWatermark(throughSeq) }), 60000));
    }
    if (cfg.socialV2?.tools?.reactEmoji !== false) {
        server.tool('qq_react_emoji', '对指定 QQ 消息贴表情回应（类似点赞/哈哈/吃瓜，不发送新消息，也不打断群聊）。适合不想发言时随手互动，或认同群友发言。messageId 支持真实 QQ message_id 或最近消息里的 seq；常见表情 ID 示例：76(赞)、66(爱心)、14(微笑)、5(流泪)、176(点赞)、128077(👍)、128514(😂)。需协议端支持（如 NapCat / LLOneBot）。', reactionFields(z), ({ key, token, messageId, emojiId, set }) => postMessage(services, '/api/socialV2/react-emoji', token, '贴表情失败', () => ({ key, messageId: String(messageId), emojiId: String(emojiId), set: set !== false }), 30000));
    }
    if (cfg.socialV2?.tools?.recallMessage !== false) {
        server.tool('qq_recall_message', '撤回机器人自己近期发出的 QQ 消息。安全限制：仅允许撤回你自己刚刚发出的消息（从 qq_get_my_recent_messages / 返回的 messageIds 获取），严禁尝试撤回群友消息。', recallFields(z), ({ key, token, messageId }) => postMessage(services, '/api/socialV2/recall-message', token, '撤回消息失败', () => ({ key, messageId: String(messageId) }), 30000));
    }
}
