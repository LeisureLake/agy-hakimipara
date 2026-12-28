function addMediaTools(tools) {
    tools.push({
        name: 'qq_list_stickers',
        description: '按情绪或标签检索猫猫表情包库，获取可用 stickerId 以便发送贴纸互动。',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: '可选：表情关键词或情绪标签（如 开心、委屈、摸头、疑问）' },
                limit: { type: 'integer', description: '返回数量（1~20，默认 10）' },
            },
        },
    }, {
        name: 'qq_send_sticker',
        description: '向当前聊天会话发送一张已收录的表情包贴纸（需先通过提示词表情列表或 qq_list_stickers 获取真实 stickerId）。',
        parameters: {
            type: 'object',
            properties: {
                stickerId: { type: 'string', description: '表情包 ID' },
            },
            required: ['stickerId'],
        },
    }, {
        name: 'qq_send_web_image',
        description: '向当前聊天会话发送一张公网图片（可配合 web_image_search 返回的 imageUrl 与 thumbUrl 使用）。',
        parameters: {
            type: 'object',
            properties: {
                imageUrl: { type: 'string', description: '公网图片直链 URL' },
                fallbackUrl: { type: 'string', description: '可选：防盗链备用缩略图 URL' },
                caption: { type: 'string', description: '可选：随图附带的简短配文' },
            },
            required: ['imageUrl'],
        },
    }, {
        name: 'qq_extract_and_send_video',
        description: '解析微博（含 t.cn 短链）、小红书、抖音、B站、X 等外链视频并提取 MP4 直接发到当前聊天会话。',
        parameters: {
            type: 'object',
            properties: {
                url: { type: 'string', description: '微博/小红书/抖音/B站/X 等视频链接' },
                caption: { type: 'string', description: '可选：随视频附带的简短配文' },
            },
            required: ['url'],
        },
    }, {
        name: 'qq_send_bili_digest_forward',
        description: '将 B 站视频链接、MP4 文件与省流总结打包成合并转发聊天记录发送到当前会话（需控制台开启省流打包转发开关；进行中任务可传 taskId 查询，部分成功可传 videoOnly=true 仅补发视频）。',
        parameters: {
            type: 'object',
            properties: {
                target: { type: 'string', description: 'B 站 BV 号、av 号或完整视频链接' },
                summary: { type: 'string', description: '结构化省流总结（1~2400 字）' },
                title: { type: 'string', description: '可选：视频标题' },
                author: { type: 'string', description: '可选：UP 主名称' },
                durationText: { type: 'string', description: '可选：时长文本' },
                includeVideo: { type: 'boolean', description: '可选：是否附带视频文件' },
                videoOnly: { type: 'boolean', description: '可选：文字已发送后仅补发视频附件' },
                taskId: { type: 'string', description: '可选：查询进行中省流投递任务状态' },
            },
        },
    });
}
function addPlatformTools(tools, canReplyToIncomingBiliDm, includeReminder) {
    tools.push(...(canReplyToIncomingBiliDm
        ? [
            {
                name: 'bili_send_dm',
                description: '回复触发本轮的当前 B 站私信，只能发往当前会话且每轮仅尝试一次。传入自然回复正文；无需传入会话令牌。',
                parameters: {
                    type: 'object',
                    properties: {
                        toMid: { type: 'string', description: '可省略；如填写必须与当前会话的 UID 相同' },
                        text: { type: 'string', description: '私信正文，最多 500 字' },
                    },
                    required: ['text'],
                    additionalProperties: false,
                },
            },
        ]
        : []), {
        name: 'bili_read_video',
        description: '读取 B 站视频标题、UP主、统计、简介、中文字幕与热门评论（只读，支持传 target、bvid 或 url）。',
        parameters: {
            type: 'object',
            properties: {
                target: { type: 'string', description: '视频 BV 号、av 号或 bilibili.com / b23.tv / bili2233.cn 链接' },
                bvid: { type: 'string', description: 'target 的别名：视频 BV 号（如 BV1xx411c7mD）' },
                url: { type: 'string', description: 'target 的别名：完整视频或短链 URL' },
                page: { type: 'integer', description: '可选：多 P 分集页码（默认 1）' },
            },
        },
    }, {
        name: 'bili_search_videos',
        description: '按关键词在 B 站搜索视频列表（返回标题、BV号、UP主、播放量与时长，只读）。',
        parameters: {
            type: 'object',
            properties: {
                keyword: { type: 'string', description: '搜索关键词（也可传 query）' },
                query: { type: 'string', description: 'keyword 的别名：搜索关键词' },
                limit: { type: 'integer', description: '返回条数（1~15，默认 8）' },
            },
        },
    }, {
        name: 'qq_compose_music',
        description: '向 AI 编曲工坊提交结构化多轨 MIDI 乐谱对象或 JSON 字符串后台渲染音频并投递到当前聊天（乐谱勿发聊天框）。',
        parameters: {
            type: 'object',
            properties: {
                score: {
                    type: 'string',
                    description: '标准乐谱 JSON 字符串：{ "title": "...", "tempo": 92, "tracks": [{ "instrument": "acoustic_grand_piano", "notes": [["E4",0,1,88]] }] }',
                },
                replyText: { type: 'string', description: '可选：随曲发送的简短聊天回复' },
            },
            required: ['score'],
        },
    }, ...(includeReminder
        ? [
            {
                name: 'qq_reminder_add',
                description: '为当前聊天会话设置跨重启持久化的定时闹钟或提醒（daily=每天，weekdays=工作日，once=单次）。',
                parameters: {
                    type: 'object',
                    properties: {
                        scheduleType: { type: 'string', enum: ['daily', 'weekdays', 'once'], description: '提醒周期类型' },
                        time: { type: 'string', description: '北京时间 HH:MM（24 小时制，如 08:00 或 21:30）' },
                        message: { type: 'string', description: '到点提醒事项内容' },
                        date: { type: 'string', description: '可选：once 单次提醒日期 YYYY-MM-DD' },
                    },
                    required: ['scheduleType', 'time', 'message'],
                },
            },
        ]
        : []));
}
function addStickerTools(tools, includeStickerCollection) {
    tools.push({
        name: 'qq_sticker_note',
        description: '更新当前会话可见的表情的备注、标签或用法。只记录已知内容。',
        parameters: {
            type: 'object',
            properties: {
                stickerId: { type: 'string', description: '表情 ID，来自会话表情列表' },
                note: { type: 'string', description: '简短备注' },
                tags: { type: 'array', items: { type: 'string' }, description: '检索标签' },
                usage: { type: 'string', description: '适合使用的场景' },
            },
            required: ['stickerId'],
        },
    });
    if (includeStickerCollection)
        tools.push({
            name: 'qq_collect_sticker',
            description: '按当前用户的要求，从当前会话收藏一张表情或梗图。仅用本轮提供的消息 ID 或序号；不要猜 ID 或收藏普通照片、截图、二维码。没看到图且不清楚内容时，备注、标签和用途留空。',
            parameters: {
                type: 'object',
                properties: {
                    messageId: { type: 'string', description: '当前会话中包含目标图的消息 ID 或序号' },
                    imageIndex: { type: 'integer', description: '消息内的图片序号，从 0 开始' },
                    remark: { type: 'string', description: '简短备注' },
                    tags: { type: 'array', items: { type: 'string' }, description: '检索标签' },
                    usage: { type: 'string', description: '适合使用的场景' },
                },
                required: ['messageId'],
            },
        });
}
export function createToolCatalog({ hasBridgeSessionAuth, canReplyToIncomingBiliDm, includeReminder, canUseStickerTools, includeStickerCollection, }) {
    const tools = [
        {
            name: 'get_current_time',
            description: '获取当前精确的北京时间（年月日、星期几、时分秒）与 UTC 时间戳。回答涉及今天几号、星期几、节日倒计时或近期时效问题前调用。',
            parameters: {
                type: 'object',
                properties: {},
            },
        },
        {
            name: 'web_search',
            description: '联网搜索最新网页资讯、百科事实、作品资料、天气或新闻摘要（只读安全搜索）。当用户询问实时信息或你不确定的事实时调用。',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: '搜索关键词' },
                    maxResults: { type: 'integer', description: '返回条数（1~8，默认 5）' },
                },
                required: ['query'],
            },
        },
        {
            name: 'web_image_search',
            description: '联网搜索公开图片链接（返回图片 imageUrl 与缩略图 thumbUrl），适合找梗图、壁纸或参考图。',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: '图片搜索关键词' },
                    maxResults: { type: 'integer', description: '返回条数（1~6，默认 4）' },
                },
                required: ['query'],
            },
        },
        {
            name: 'cat_memory_lookup',
            description: '在「猫的记忆」长期记忆库中按关键词深查当前会话可见的历史事实、偏好与约定（严格隔离私聊隐私）。',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: '要检索的记忆关键词（如人名、喜好、游戏、约定）' },
                    limit: { type: 'integer', description: '返回条数上限（1~10，默认 6）' },
                },
                required: ['query'],
            },
        },
    ];
    if (hasBridgeSessionAuth) {
        addMediaTools(tools);
        addPlatformTools(tools, canReplyToIncomingBiliDm, includeReminder);
    }
    if (canUseStickerTools)
        addStickerTools(tools, includeStickerCollection);
    return tools;
}
