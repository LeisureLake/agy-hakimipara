// 共享的敏感信息审计正则：桥接回复、MCP 发送、审批/提问文本等统一使用，避免两处维护不一致。
// 拦截本机路径/凭据特征；凭据关键词需带赋值关系才判定，避免误伤正常聊天。
// UNC 的主机/共享名之间只有一个反斜杠；JSON 键名可能带引号。
// 这是内容审计的启发式规则，不能代替会话权限控制或对已知令牌的精确拦截。
//
// 两道内容闸门是**有意互补**的，不是重复实现：
//   ① 这里（启发式）：抓"长得像路径 / 像凭据赋值"的文本，任何一条出站文本都能过；
//   ② KNOWN_AGENT_TOKENS 精确名单（bridge.js）：抓**已知的**会话令牌原文，
//      覆盖 onebotSend / redactKnownTokensOnly 这类刻意不跑 SENSITIVE_RE 的发送路径。
// 为什么第二条不可省：32 位十六进制的裸会话令牌**不匹配**下面的正则（它既不是路径，
// 也没有 token= 这种赋值形态），只有精确名单能拦住它。
// 反过来，**不要**为了让这条正则"顺带"覆盖裸 32-hex 而往里加 [0-9a-f]{32}：
// 表情 md5、图片 URL、消息里的十六进制串本身就是 32-hex，加进去会把正常的表情包与消息
// 整条拦掉/打码（误伤面远大于收益）。要收紧令牌泄漏，请走精确名单那条路。
//
// ── 伪装归一化与防日常误伤 ──────────────────────────────────────────────────
//
// 攻击者可通过全角符号（`C：＼Users＼…`）、零宽字符（`C:\u200b\Users\…`）、单字插空格/连字符
// （`t o k e n = a b c` / `to-ken=abc`）或整段 Base64 编码绕过逐字匹配；但无差别把所有普通英文单词间
// 的空格全部删光再跑路径和中文「是/为」规则，会把 `选项 A: / B`、`颜文字 T:/ 哈哈`、`cookie 是我最爱吃的`、
// `The secret: always eat fish!` 全部误拦。
//
// 因此这里将检测拆为两层：
//   1. `BASE_SENSITIVE_RE`：在保留正常词间空格的规范化形式（NFKC + 剥零宽）及严格往返 Base64 解码形式上运行，
//      覆盖本机路径、高置信令牌前缀（ghp_/AIza/sk-/Bearer）与显式凭据赋值（中文「是/为」仅拦截右侧为 ASCII 凭据串）；
//   2. `COMPACT_CREDENTIAL_RE`：仅折叠单字符隔空插白与标识符分隔符 `._-`，专门抓混淆形态的显式 `[:=：]` 凭据赋值。
/** NFKC 归一 + 剥掉零宽与双向控制字符。 */
export function normalizeSensitiveText(value) {
    return String(value ?? '')
        .normalize('NFKC')
        .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '');
}
function compactObfuscatedText(text) {
    // 1) 折叠单字符隔空插白（如 `t o k e n` -> `token`、`a b c 1 2 3` -> `abc123`、`密 码` -> `密码`），保留多字母英文单词间空格
    let out = String(text ?? '').replace(/(?<![A-Za-z0-9])[A-Za-z0-9\u4e00-\u9fff](?:[ \t._-]+[A-Za-z0-9\u4e00-\u9fff]){2,}(?![A-Za-z0-9])/g, (run) => run.replace(/[ \t._-]+/g, ''));
    // 2) 折叠标识符内部的连字符/点/下划线（如 `to-ken` -> `token`、`api_key` -> `apikey`）与赋值符两侧空白
    out = out.replace(/(?<=[A-Za-z0-9])[._-]+(?=[A-Za-z0-9])/g, '').replace(/[ \t]*([:=：])[ \t]*/g, '$1');
    return out;
}
function collectCanonicalAndCompactForms(value) {
    const canonical = normalizeSensitiveText(value);
    const canonicalForms = new Set([canonical]);
    const compactForms = new Set([compactObfuscatedText(canonical)]);
    const seeds = [canonical, canonical.replace(/[\s]+/g, '')];
    for (const seed of seeds) {
        for (const match of seed.matchAll(/[A-Za-z0-9+/_-]{16,}={0,2}/g)) {
            const raw = match[0].replace(/-/g, '+').replace(/_/g, '/');
            const padded = raw.replace(/=+$/, '');
            if (padded.length % 4 === 1)
                continue;
            const buffer = Buffer.from(padded, 'base64');
            if (buffer.length === 0)
                continue;
            if (buffer.toString('base64').replace(/=+$/, '') !== padded)
                continue; // 非严格 base64
            const decoded = buffer.toString('utf8');
            if (!Buffer.from(decoded, 'utf8').equals(buffer))
                continue; // 非合法 UTF-8
            const text = normalizeSensitiveText(decoded);
            canonicalForms.add(text);
            compactForms.add(compactObfuscatedText(text));
        }
    }
    return { canonicalForms: [...canonicalForms], compactForms: [...compactForms] };
}
/** 生成一份文本的等价形式集合，供逐条判定或外部诊断。 */
export function sensitiveTextForms(value) {
    const { canonicalForms, compactForms } = collectCanonicalAndCompactForms(value);
    return [...new Set([...canonicalForms, ...compactForms])];
}
const WIN_BACKSLASH_PATH_SRC = String.raw `(?<![A-Za-z0-9])[A-Za-z]:\\[A-Za-z0-9_.\u4e00-\u9fff~$-][^\s"'<>|]*`;
const WIN_SLASH_KNOWN_ROOTS_SRC = String.raw `(?:Users|Windows|Program\s*Files(?:\s*\(x86\))?|ProgramData|AppData|Temp|tmp|inetpub|Documents|Downloads|Desktop|cat-workspace)(?=$|[\\/\s"'<>|，。；！？、)])`;
const WIN_SLASH_PATH_SRC = String.raw `(?<![A-Za-z0-9])[A-Za-z]:\/(?:${WIN_SLASH_KNOWN_ROOTS_SRC}|[A-Za-z0-9_.\u4e00-\u9fff~$-]+(?:\/[A-Za-z0-9_.\u4e00-\u9fff~$-][^\s"'<>|]*|\.[A-Za-z0-9]{1,10}\b))[^\s"'<>|]*`;
const UNC_OR_UNIX_PATH_SRC = String.raw `\\\\[^\\\s"'<>|]+\\[^\s"'<>|]+|(?<![A-Za-z0-9])(?:\/home\/|\/Users\/|\/etc\/|\/var\/|\/root\/)[^\s"'<>|]*`;
const KNOWN_KEY_PREFIX_SRC = String.raw `\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b|\bAIza[0-9A-Za-z_-]{30,}\b|\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b|\bbearer\s+[A-Za-z0-9_\-./+=]{12,}`;
const ALL_CRED_KEYS_SRC = String.raw `(?:(?<![A-Za-z0-9])(?:token|password|passwd|secret|api[_-]?key|authorization|bearer|access[_-]?key|credential|sessdata|bili[_-]?jct|cookie)(?![A-Za-z0-9])|密码|密钥|口令)`;
const STRICT_COLON_KEYS_SRC = String.raw `(?:(?<![A-Za-z0-9])(?:password|passwd|api[_-]?key|authorization|bearer|access[_-]?key|credential|sessdata|bili[_-]?jct)(?![A-Za-z0-9])|密码|密钥|口令)`;
const POLYSEMOUS_COLON_KEYS_SRC = String.raw `(?<![A-Za-z0-9])(?:token|secret|cookie)(?![A-Za-z0-9])`;
const NON_PLACEHOLDER_LOOKAHEAD = String.raw `(?!(?:null|none|true|false|undefined)\b)`;
const CRED_ASSIGN_SRC = [
    // 1. 显式等号赋值（token=abc、SESSDATA=...、bili_jct=...、密码=1234）
    String.raw `${ALL_CRED_KEYS_SRC}["']?\s*=\s*["']?${NON_PLACEHOLDER_LOOKAHEAD}[A-Za-z0-9_@#$%^&*+=.~/-]{3,}`,
    // 2. 明确凭据键的冒号赋值（api_key: xxx、password: xxx、密码: 123456、Authorization: Basic ...）
    String.raw `${STRICT_COLON_KEYS_SRC}["']?\s*[:：]\s*(?:bearer\s+)?["']?${NON_PLACEHOLDER_LOOKAHEAD}[A-Za-z0-9_@#$%^&*+=.~/-]{4,}`,
    // 3. 日常多义英文词（token/secret/cookie）冒号赋值：要求值含数字/符号或长度 >= 12，避免误拦 "The secret: always eat fish!"
    String.raw `${POLYSEMOUS_COLON_KEYS_SRC}["']?\s*[:：]\s*["']?${NON_PLACEHOLDER_LOOKAHEAD}(?:[A-Za-z0-9_@#$%^&*+=.~/-]{12,}|(?=[A-Za-z0-9_@#$%^&*+=.~/-]*[0-9_@#$%^&*+=.~/-])[A-Za-z0-9_@#$%^&*+=.~/-]{4,})`,
    // 4. 中文系动词「是/为」：仅当右侧为 ASCII 类凭据串（>=4 位）时拦截，放行「密码是什么呀」「口令是哈基米」「cookie 是我最爱吃的」
    String.raw `${ALL_CRED_KEYS_SRC}["']?\s*(?:是|为)\s*["']?${NON_PLACEHOLDER_LOOKAHEAD}[A-Za-z0-9_@#$%^&*+=.~/-]{4,}`,
].join('|');
const BASE_SENSITIVE_RE = new RegExp(`(${WIN_BACKSLASH_PATH_SRC}|${WIN_SLASH_PATH_SRC}|${UNC_OR_UNIX_PATH_SRC}|${KNOWN_KEY_PREFIX_SRC}|${CRED_ASSIGN_SRC})`, 'i');
// 紧凑混淆形式专用：抓单字符隔空插白或连字符混淆的显式 [:=：] 凭据赋值（如 `t o k e n = a b c 1 2 3`、`to-ken=sk_123`）
const COMPACT_CREDENTIAL_RE = new RegExp([
    String.raw `(?:(?<![A-Za-z0-9])(?:token|password|passwd|secret|apikey|authorization|bearer|accesskey|credential|sessdata|bilijct|cookie)(?![A-Za-z0-9])|密码|密钥|口令)["']?=["']?${NON_PLACEHOLDER_LOOKAHEAD}[A-Za-z0-9_@#$%^&*+=~/.-]{3,}`,
    String.raw `(?:(?<![A-Za-z0-9])(?:password|passwd|apikey|authorization|bearer|accesskey|credential|sessdata|bilijct)(?![A-Za-z0-9])|密码|密钥|口令)["']?[:：]["']?${NON_PLACEHOLDER_LOOKAHEAD}[A-Za-z0-9_@#$%^&*+=~/.-]{4,}`,
    String.raw `(?<![A-Za-z0-9])(?:token|secret|cookie)(?![A-Za-z0-9])["']?[:：]["']?${NON_PLACEHOLDER_LOOKAHEAD}(?:[A-Za-z0-9_@#$%^&*+=~/.-]{12,}|(?=[A-Za-z0-9_@#$%^&*+=~/.-]*[0-9_@#$%^&*+=~/.-])[A-Za-z0-9_@#$%^&*+=~/.-]{4,})`,
].join('|'), 'i');
/**
 * 结构化敏感判定：`.test()` 会先归一化再分层匹配（伪装形态也能命中，且不误伤日常口语）。
 *
 * 保持 `RegExp` 的形状（`source` / `flags` / `.test()`）是为了不改动既有调用方 ——
 * 桥接里有多处直接用 `SENSITIVE_RE.test(...)`，还有一处用 `SENSITIVE_RE.source` 动态补 `g` 做替换。
 */
export const SENSITIVE_RE = new (class StructuredSensitiveRegExp extends RegExp {
    test(value) {
        const { canonicalForms, compactForms } = collectCanonicalAndCompactForms(value);
        if (canonicalForms.some((form) => BASE_SENSITIVE_RE.test(form)))
            return true;
        return compactForms.some((form) => COMPACT_CREDENTIAL_RE.test(form));
    }
})(BASE_SENSITIVE_RE.source, BASE_SENSITIVE_RE.flags);
/** 供需要"原始正则"的调用方使用（例如做替换时）。 */
export const SENSITIVE_PATTERN = BASE_SENSITIVE_RE;
// 诊断标签允许供应商/模型和本地模型的 :tag，但不展示地址、凭据或任意响应文本。
const MODEL_LABEL_RE = /^[\p{L}\d_][\p{L}\d._+-]*(?:\/[\p{L}\d_][\p{L}\d._+-]*)*(?::[\w.-]+)?$/u;
const MODEL_HOST_RE = /(?:^|\/)(?:localhost\b|(?:\d{1,3}\.){3}\d{1,3}\b)|\.(?:internal|local|lan)\b|:\d+$/i;
export function safeModelLabel(value, keys = []) {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || name.length > 100 || !MODEL_LABEL_RE.test(name) || MODEL_HOST_RE.test(name))
        return '';
    if (SENSITIVE_RE.test(name) || /(?:^|[/:])(?:sk-|gh[pousr]_|github_pat_|AIza)/i.test(name))
        return '';
    if (keys.some((key) => key && (key.length >= 6 ? name.includes(key) : name.split(/[/:]/).includes(key))))
        return '';
    return name;
}
export function isAllowed(allowList, denyList, id, allowAllWhenEmpty, accessMode = 'whitelist') {
    const s = String(id);
    if (denyList.includes(s))
        return false;
    if (accessMode === 'blacklist')
        return true;
    if (allowList.length > 0)
        return allowList.includes(s);
    return allowAllWhenEmpty;
}
export function privateToolScope({ RAW_SELF_KEY_ENV, RAW_OWNER_BILI_MID, RAW_OWNER_QQ_FOR_MCP, RAW_OWNER_WX_FOR_MCP, cfg, isOwnerChatSelfKeyForMcp, }) {
    const PRIVATE_BILI_DOUYIN_TOOL_NAMES = new Set([
        'bili_get_inbox',
        'bili_get_dm_messages',
        'bili_send_dm',
        'bili_reply_comment',
        'ncm_room_join',
        'ncm_queue_control',
    ]);
    function isPrivateBiliDouyinTool(name) {
        return PRIVATE_BILI_DOUYIN_TOOL_NAMES.has(name) || String(name || '').startsWith('douyin_');
    }
    function isPrivateBiliDouyinToolAllowedForSelfEnv(name) {
        if (!isPrivateBiliDouyinTool(name))
            return true;
        if (!RAW_SELF_KEY_ENV)
            return true;
        const isOwnerChat = isOwnerChatSelfKeyForMcp();
        const isOwnerBili = Boolean(RAW_OWNER_BILI_MID) && RAW_SELF_KEY_ENV === `bili-dm:${RAW_OWNER_BILI_MID}`;
        if (isOwnerChat || isOwnerBili)
            return true;
        if (RAW_SELF_KEY_ENV === 'douyin-watch' || RAW_SELF_KEY_ENV.startsWith('douyin-')) {
            return String(name || '').startsWith('douyin_');
        }
        if (/^bili-dm:\d{1,20}$/.test(RAW_SELF_KEY_ENV)) {
            return name === 'bili_get_dm_messages' || name === 'bili_send_dm';
        }
        const inboxMatch = /^bili-inbox:(\d{1,20})$/.exec(RAW_SELF_KEY_ENV);
        if (inboxMatch) {
            if (name === 'bili_reply_comment')
                return true;
            if (name === 'bili_send_dm' && RAW_OWNER_BILI_MID && inboxMatch[1] === RAW_OWNER_BILI_MID)
                return true;
            return false;
        }
        if (RAW_SELF_KEY_ENV === 'bili-roam' || RAW_SELF_KEY_ENV === 'bili-roam-comment') {
            return name === 'bili_reply_comment' || name === 'bili_send_dm';
        }
        return false;
    }
    function isOwnerProactiveToolAllowedForSelfEnv(name) {
        if (name !== 'qq_owner_proactive_control')
            return true;
        const hasAnyOwner = Boolean(RAW_OWNER_QQ_FOR_MCP || RAW_OWNER_WX_FOR_MCP || String(cfg.wechat?.ownerWechatId ?? '').trim());
        if (!hasAnyOwner)
            return false;
        if (!RAW_SELF_KEY_ENV)
            return true;
        return isOwnerChatSelfKeyForMcp();
    }
    function enforcePrivateBiliDouyinSelfScope(name, canonicalArgs) {
        if (!RAW_SELF_KEY_ENV || !isPrivateBiliDouyinTool(name))
            return null;
        const isOwnerChat = isOwnerChatSelfKeyForMcp();
        const isOwnerBili = Boolean(RAW_OWNER_BILI_MID) && RAW_SELF_KEY_ENV === `bili-dm:${RAW_OWNER_BILI_MID}`;
        if (isOwnerChat || isOwnerBili)
            return null;
        const dmMatch = /^bili-dm:(\d{1,20})$/.exec(RAW_SELF_KEY_ENV);
        if (dmMatch) {
            const friendMid = dmMatch[1];
            if (name === 'bili_get_dm_messages') {
                const reqMid = String(canonicalArgs?.mid ?? '').trim();
                if (reqMid && reqMid !== friendMid) {
                    return `会话越权拒绝：当前会话仅绑定 B 站好友 UID:${friendMid}，不能读取 UID:${reqMid} 的私信记录`;
                }
                if (canonicalArgs && !reqMid)
                    canonicalArgs.mid = friendMid;
                return null;
            }
            if (name === 'bili_send_dm') {
                const toMid = String(canonicalArgs?.toMid ?? '').trim();
                if (toMid && toMid !== friendMid) {
                    return `会话越权拒绝：当前会话仅绑定 B 站好友 UID:${friendMid}，不能向 UID:${toMid} 发送私信`;
                }
                if (canonicalArgs && !toMid)
                    canonicalArgs.toMid = friendMid;
                return null;
            }
        }
        const inboxMatch = /^bili-inbox:(\d{1,20})$/.exec(RAW_SELF_KEY_ENV);
        if (inboxMatch && name === 'bili_send_dm') {
            const inboxMid = inboxMatch[1];
            if (!RAW_OWNER_BILI_MID || inboxMid !== RAW_OWNER_BILI_MID) {
                return '会话越权拒绝：非主人评论通知会话禁止发送 B 站私信';
            }
            const toMid = String(canonicalArgs?.toMid ?? '').trim();
            if (toMid && toMid !== RAW_OWNER_BILI_MID) {
                return '会话越权拒绝：评论通知会话仅允许向主人 UID 发送私信';
            }
            if (canonicalArgs && !toMid)
                canonicalArgs.toMid = RAW_OWNER_BILI_MID;
        }
        return null;
    }
    return {
        isPrivateBiliDouyinToolAllowedForSelfEnv,
        isOwnerProactiveToolAllowedForSelfEnv,
        enforcePrivateBiliDouyinSelfScope,
    };
}
const GROUP_FORBIDDEN_TOOLS = new Set([
    'qq_send_private_message',
    'qq_list_groups',
    'qq_get_group_history',
    'qq_remote_task',
]);
const GROUP_READONLY_WRITE_TEXT_TOOLS = new Set([
    'qq_send_message',
    'qq_send_burst',
    'qq_send_group_message',
    'qq_reply',
]);
const GROUP_ACTION_TOOL_CATEGORY = new Map([
    ['qq_speak', 'voice'],
    ['qq_send_voice', 'voice'],
    ['qq_list_voices', 'voice'],
    ['qq_send_self_image', 'imageGen'],
    ['qq_send_generated_image', 'imageSend'],
    ['qq_send_web_image', 'imageGen'],
    ['qq_extract_and_send_video', 'videoExtract'],
    ['qq_send_bili_digest_forward', 'biliDigest'],
    ['qq_codex_generate_image', 'imageGen'],
    ['qq_share_music', 'music'],
    ['qq_compose_music', 'music'],
    ['music_listen', 'music'],
    ['music_search', 'music'],
    ['ncm_analyze_track', 'music'],
    ['qq_reminder_add', 'reminder'],
    ['qq_reminder_list', 'reminder'],
    ['qq_reminder_remove', 'reminder'],
    ['qq_send_poke', 'poke'],
    ['wechat_pat', 'poke'],
    ['wechat_send_file', 'imageGen'],
    ['qq_list_faces', 'stickerOp'],
    ['qq_collect_sticker', 'stickerOp'],
    ['qq_sticker_note', 'stickerOp'],
    ['qq_set_sticker_remark', 'stickerOp'],
    ['qq_react_emoji', 'reactionOrRecall'],
    ['qq_recall_message', 'reactionOrRecall'],
    ['qq_schedule_adjust', 'scheduleAdjust'],
    ['qq_qzone', 'qzone'],
    ['qq_roll_dice', 'trpgDice'],
    ['qq_trpg_sheet', 'trpgDice'],
]);
const CLIENT_LS_SLIM_REDUNDANT_TOOLS = new Set([
    // 已被统一 qq_send_message 100% 覆盖的旧版/重复发送工具
    'qq_send_group_message',
    'qq_send_private_message',
    'qq_reply',
    'qq_send_burst',
    // 旧版无令牌/低频诊断工具
    'qq_list_groups',
    'qq_get_group_history',
    'qq_status',
    'qq_social_state',
    'qq_report_feedback',
    'qq_get_my_recent_messages',
    'qq_get_active_members',
    // 旧版预录音频库工具（已被 qq_speak TTS 语音取代）
    'qq_send_voice',
    'qq_list_voices',
    // 旧版 JSON 轻量记忆增删工具（已被 SQLite L0/L1/L2 自动记忆 + <lookup/> + 跨端共享记忆取代）
    'qq_memory_append',
    'qq_memory_query',
    'qq_memory_remove',
    'qq_memory_clear',
    // 低频管理/候选提交类重复工具
    'qq_set_sticker_remark',
    'qq_sticker_note',
    'qq_slang_submit',
    'qq_get_self_image',
]);
const CLIENT_LS_SLIM_HIDDEN_OPTIONAL_FIELDS = Object.freeze({
    qq_send_message: new Set([
        'gapMode',
        'gapMs',
        'gaps',
        'affectionEmotionTag',
        'affectionEmotionLabel',
        'affectionMilestone',
    ]),
    qq_adjust_affection: new Set(['emotionTag', 'emotionLabel', 'milestone']),
    qq_send_bili_digest_forward: new Set(['taskId', 'videoOnly']),
});
function compactFieldSchemaForClientLsSlim(z, toolName, fieldName, zodField) {
    if (!zodField || typeof zodField.describe !== 'function')
        return zodField;
    if (fieldName === 'key')
        return zodField.describe('会话 key');
    if (fieldName === 'token')
        return zodField.describe('会话令牌');
    if (toolName === 'qq_set_wake_config' && fieldName === 'config') {
        return z
            .object({
            mode: z.string().optional().describe('diving=潜水，active=活跃'),
            triggers: z
                .object({
                atMention: z.boolean().optional(),
                nameMention: z.boolean().optional(),
                speakerIds: z
                    .array(z.union([z.number(), z.string()]))
                    .max(20)
                    .optional(),
                keywords: z.union([z.array(z.union([z.string(), z.number()])), z.string()]).optional(),
                question: z.boolean().optional(),
                poke: z.boolean().optional(),
                anyMessage: z.boolean().optional(),
                probability: z.number().optional(),
            })
                .passthrough()
                .optional(),
        })
            .passthrough()
            .describe('唤醒触发配置');
    }
    const rawDesc = typeof zodField.description === 'string' ? zodField.description : '';
    if (!rawDesc || rawDesc.length <= 28)
        return zodField;
    const stripped = rawDesc
        .replace(/（[^）]{10,}）/g, '')
        .replace(/\([^)]{14,}\)/g, '')
        .split(/[；;。]/)[0]
        .trim();
    return stripped && stripped.length < rawDesc.length
        ? zodField.describe(stripped.slice(0, 48))
        : zodField.describe(rawDesc.slice(0, 48));
}
const CLIENT_LS_SLIM_BILI_AUTH_TOOLS = new Set([
    'bili_get_user_dynamics',
    'bili_read_dynamic_comments',
    'bili_status',
    'bili_get_inbox',
    'bili_get_dm_messages',
    'bili_send_dm',
    'bili_reply_comment',
]);
export function buildPublicToolFields(z, name, schema, isClientLsSlim, aliases) {
    const required = new Set();
    for (const [canonical] of Object.entries(aliases)) {
        if (!schema[canonical].isOptional())
            required.add(canonical);
    }
    const shape = {};
    if (isClientLsSlim) {
        const hiddenSet = CLIENT_LS_SLIM_HIDDEN_OPTIONAL_FIELDS[name] || null;
        for (const [fieldKey, fieldSchema] of Object.entries(schema || {})) {
            if (hiddenSet && hiddenSet.has(fieldKey) && fieldSchema?.isOptional?.())
                continue;
            const compacted = compactFieldSchemaForClientLsSlim(z, name, fieldKey, fieldSchema);
            shape[fieldKey] = Object.prototype.hasOwnProperty.call(aliases, fieldKey)
                ? compacted.optional()
                : compacted;
        }
    }
    else {
        Object.assign(shape, schema);
        for (const [canonical, alternatives] of Object.entries(aliases)) {
            shape[canonical] = schema[canonical].optional();
            for (const alias of alternatives)
                shape[alias] = schema[canonical].optional().describe(`${canonical} 的别名；请只使用一种写法`);
        }
        if (schema &&
            !Object.prototype.hasOwnProperty.call(schema, 'key') &&
            Object.prototype.hasOwnProperty.call(schema, 'token')) {
            shape.key = z.string().optional().describe('无需传入（兼容忽略模型顺手传入的会话 key）');
        }
    }
    return { shape, required };
}
export function evaluateRegistration(name, canonicalKey, { selfKey, mcpProfile, mcpHost, allowedCategories, scopedReadOnlyMcp, clientLsSlimMcp, preSleepWaitEnabled, trpgEnabled, douyinActive, biliEnabled, biliAuthActive, ncmEnabled, ncmActive, remoteTaskActive, groupAdminActive, qzoneActive, qqFaceEnabled, qqFaceExposeInClientLs, allowNativeFace, composerActive, whaleWechatActive, }) {
    const normSelf = canonicalKey(selfKey) ||
        String(selfKey || '')
            .trim()
            .toLowerCase();
    const normProfile = String(mcpProfile || '')
        .trim()
        .toLowerCase();
    const normHost = String(mcpHost || '')
        .trim()
        .toLowerCase();
    const isGroupSelf = /^(?:wechat:)?group:\d+$/.test(normSelf);
    const forceGroupProfile = normProfile === 'group_scoped' || normProfile === 'group_readonly';
    let effectiveProfile = 'full';
    if (forceGroupProfile || normProfile === 'full' || normProfile === 'client_ls_slim') {
        effectiveProfile = normProfile;
    }
    else if (isGroupSelf) {
        effectiveProfile = scopedReadOnlyMcp === true ? 'group_readonly' : 'group_scoped';
    }
    else if (!normSelf && clientLsSlimMcp !== false && normHost === 'client-ls') {
        effectiveProfile = 'client_ls_slim';
    }
    const toolName = String(name || '');
    const isWechat = normSelf.startsWith('wechat:');
    const isNcm = toolName.startsWith('ncm_');
    if (isNcm && !ncmEnabled) {
        return { allowed: false, reason: 'ncmPhysicalOff', profile: effectiveProfile };
    }
    if (name === 'qq_remote_task' && !remoteTaskActive) {
        return { allowed: false, reason: 'remoteTaskPhysicalOff', profile: effectiveProfile };
    }
    if (name === 'qq_group_admin' && !groupAdminActive) {
        return { allowed: false, reason: 'groupAdminPhysicalOff', profile: effectiveProfile };
    }
    if (name === 'qq_qzone' && !qzoneActive) {
        return { allowed: false, reason: 'qzonePhysicalOff', profile: effectiveProfile };
    }
    if (name === 'qq_compose_music' && !composerActive) {
        return { allowed: false, reason: 'composerPhysicalOff', profile: effectiveProfile };
    }
    if (name === 'qq_list_faces') {
        if (qqFaceEnabled !== true || allowNativeFace === false) {
            return { allowed: false, reason: 'qqFaceOff', profile: effectiveProfile };
        }
        if (isWechat) {
            return { allowed: false, reason: 'qqOnlySession', profile: effectiveProfile };
        }
        if (effectiveProfile === 'client_ls_slim' && qqFaceExposeInClientLs !== true) {
            return { allowed: false, reason: 'clientLsSlimFaceHinted', profile: effectiveProfile };
        }
    }
    if (toolName.startsWith('wechat_')) {
        if (normSelf && !isWechat) {
            return { allowed: false, reason: 'wechatOnlySession', profile: effectiveProfile };
        }
        if (effectiveProfile === 'client_ls_slim' && !normSelf && !whaleWechatActive) {
            return { allowed: false, reason: 'clientLsSlimWechatIdle', profile: effectiveProfile };
        }
    }
    const evaluateClientPolicy = () => {
        if ((isGroupSelf || forceGroupProfile) && effectiveProfile !== 'full') {
            if (GROUP_FORBIDDEN_TOOLS.has(name)) {
                return { allowed: false, reason: 'groupForbidden', profile: effectiveProfile };
            }
        }
        if (effectiveProfile === 'client_ls_slim') {
            if (CLIENT_LS_SLIM_REDUNDANT_TOOLS.has(name)) {
                return { allowed: false, reason: 'clientLsSlimRedundant', profile: effectiveProfile };
            }
            if (name === 'qq_wait_for_messages' && !preSleepWaitEnabled) {
                return { allowed: false, reason: 'clientLsSlimNoPreSleep', profile: effectiveProfile };
            }
            if ((name === 'qq_roll_dice' || name === 'qq_trpg_sheet') && !trpgEnabled) {
                return { allowed: false, reason: 'clientLsSlimTrpgOff', profile: effectiveProfile };
            }
            if (toolName.startsWith('douyin_') && !douyinActive) {
                return { allowed: false, reason: 'clientLsSlimDouyinIdle', profile: effectiveProfile };
            }
            if (CLIENT_LS_SLIM_BILI_AUTH_TOOLS.has(name) && !biliEnabled) {
                return { allowed: false, reason: 'clientLsSlimBiliOff', profile: effectiveProfile };
            }
            if (CLIENT_LS_SLIM_BILI_AUTH_TOOLS.has(name) && !biliAuthActive) {
                return { allowed: false, reason: 'clientLsSlimBiliUnauthed', profile: effectiveProfile };
            }
            if (isNcm && !ncmActive) {
                return { allowed: false, reason: 'clientLsSlimNcmIdle', profile: effectiveProfile };
            }
        }
        if (effectiveProfile === 'group_readonly') {
            if (GROUP_READONLY_WRITE_TEXT_TOOLS.has(name)) {
                return { allowed: false, reason: 'scopedReadOnlyTextWrite', profile: effectiveProfile };
            }
            const rawCats = String(allowedCategories || '').trim();
            if (rawCats && rawCats !== '*' && GROUP_ACTION_TOOL_CATEGORY.has(name)) {
                const allowedSet = rawCats.toLowerCase() === 'none'
                    ? new Set()
                    : new Set(rawCats
                        .split(',')
                        .map((item) => item.trim())
                        .filter(Boolean));
                const toolCat = GROUP_ACTION_TOOL_CATEGORY.get(name);
                const isCatAllowed = allowedSet.has(toolCat) || (toolCat === 'imageSend' && allowedSet.has('imageGen'));
                if (!isCatAllowed) {
                    return { allowed: false, reason: `scopedCategory:${toolCat}`, profile: effectiveProfile };
                }
            }
        }
        return { allowed: true, reason: '', profile: effectiveProfile };
    };
    return evaluateClientPolicy();
}
export function normalizeWakeFields(config, foldArgumentAliases) {
    const next = { ...config };
    if (next.mode !== undefined) {
        const mode = String(next.mode).trim().toLowerCase();
        if (['diving', 'silent', 'quiet', 'sleep', 'normal', '潜水', '安静', '正常'].includes(mode))
            next.mode = 'diving';
        else if (['active', 'chat', 'talking', '活跃'].includes(mode))
            next.mode = 'active';
        else
            throw new Error('mode 无效：请使用 diving（潜水/安静）或 active（活跃）');
    }
    if (next.triggers) {
        const triggers = { ...next.triggers };
        for (const field of ['keywords', 'keyword']) {
            if (triggers[field] === undefined)
                continue;
            if (typeof triggers[field] === 'boolean') {
                throw new Error('keyword/keywords 需要关键词字符串或数组；不能用布尔值开启，保留原关键词时请省略该字段');
            }
            triggers[field] = (Array.isArray(triggers[field]) ? triggers[field] : triggers[field].split(/[,，、\s]+/))
                .map((value) => String(value).trim())
                .filter(Boolean);
        }
        next.triggers = foldArgumentAliases(triggers, {
            atMention: ['at'],
            nameMention: ['name'],
            keywords: ['keyword'],
            probability: ['prob'],
        });
    }
    return next;
}
export function sessionFields(z) {
    return {
        key: z
            .string()
            .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
        token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
    };
}
export function groupAdminFields(z) {
    return {
        token: z.string().describe('当前会话令牌（见唤醒提示中的【会话令牌】）'),
        action: z
            .enum(['mute', 'unmute', 'kick', 'set_card'])
            .describe('群管动作：mute=禁言，unmute=解禁，kick=踢人，set_card=改群名片'),
        targetUserId: z.union([z.string(), z.number()]).describe('目标群成员 QQ 号'),
        targetGroupId: z
            .union([z.string(), z.number()])
            .optional()
            .describe('目标群号（群聊会话自动锁定当前群可省略；主人私聊会话必填）'),
        durationSec: z
            .union([z.number(), z.string()])
            .optional()
            .describe('action="mute" 时禁言时长（秒或 10m/2h/1d，默认 600 秒，最大 30 天）'),
        rejectAddRequest: z
            .boolean()
            .optional()
            .describe('action="kick" 时是否同时拉黑拒绝再次加群，默认 false'),
        card: z.string().max(60).optional().describe('action="set_card" 时的新群名片（传空串清除群名片）'),
    };
}
export function qzoneFields(z) {
    return {
        action: z
            .enum(['status', 'list_feeds', 'list_friend_feeds', 'publish', 'like', 'comment', 'delete'])
            .describe('动作：status=查看空间状态与今日配额，list_feeds=读取指定QQ空间说说，list_friend_feeds=刷好友动态广场最新说说，publish=发布图文说说，like=点赞说说，comment=评论说说，delete=删除说说'),
        content: z
            .string()
            .max(800)
            .optional()
            .describe('publish 说说正文（<=800字）或 comment 评论内容（<=240字）'),
        imagePaths: z
            .array(z.string().min(1).max(500))
            .max(9)
            .optional()
            .describe('可选：publish 配图本地路径列表（最多 9 张，仅限 AGY 生图工作室/会话媒体缓存白名单目录）'),
        tid: z.string().max(80).optional().describe('like / comment / delete 目标说说的 tid'),
        targetUin: z
            .string()
            .max(20)
            .optional()
            .describe('可选：目标空间主人 QQ 号（留空默认为机器人自身空间）'),
        count: z
            .number()
            .int()
            .min(1)
            .max(20)
            .optional()
            .describe('list_feeds / list_friend_feeds 读取条数（1~20，默认 10）'),
        token: z.string().optional().describe('可选：当前唤醒会话令牌'),
    };
}
export function proactiveControlFields(z) {
    return {
        key: z.string().describe('当前管理员私聊会话 key，格式 qq:private:QQ号'),
        token: z.string().describe('当前会话令牌'),
        action: z
            .enum(['status', 'enter_sleep', 'cancel_sleep', 'create_alarm', 'cancel_alarm', 'adjust_slot'])
            .describe('操作类型：status查看状态 / enter_sleep开启休眠并设早安催醒 / cancel_sleep取消休眠 / create_alarm创建低中高三档催促闹钟 / cancel_alarm结束闹钟 / adjust_slot根据主人作息调整6时段权重'),
        tier: z
            .enum(['sleep', 'low', 'mid', 'high'])
            .optional()
            .describe('档位：create_alarm 用 low/mid/high；adjust_slot 用 sleep/low/mid/high'),
        title: z.string().max(120).optional().describe('闹钟提醒事项内容（create_alarm / enter_sleep 时填）'),
        delayMin: z
            .number()
            .min(1)
            .max(1440)
            .optional()
            .describe('几分钟后触发（如十分钟后填 10；高档默认 30 分钟可不填）'),
        targetTime: z.string().max(32).optional().describe('明确北京时间点，如 "08:00" 或 "2026-12-11 08:00"'),
        alarmDelayMin: z
            .number()
            .min(1)
            .max(1440)
            .optional()
            .describe('enter_sleep 时自定义早安闹钟分钟数（不填默认按设置页小时数）'),
        alarmId: z.string().optional().describe('cancel_alarm 时传入要结束的闹钟 ID'),
        slotIndex: z.number().int().min(0).max(5).optional().describe('adjust_slot 时传入 0~5 对应 6 个时段'),
        name: z.string().max(20).optional().describe('adjust_slot 时可选更新时段名称'),
        reason: z.string().max(100).optional().describe('可选说明原因（写入运行日志）'),
    };
}
export function historySearchFields(z) {
    return {
        ...sessionFields(z),
        query: z.string().optional().describe('检索关键词（可选；省略时按时间倒序浏览历史记录）'),
        sender: z.string().optional().describe('按发言人昵称模糊过滤（可选）'),
        userId: z.string().optional().describe('按发言人 QQ 号精确过滤（可选）'),
        daysAgo: z.number().optional().describe('仅查最近 N 天内（例如 7 表示最近 7 天，可选）'),
        startTime: z
            .union([z.number(), z.string()])
            .optional()
            .describe('起始时间（毫秒时间戳或 ISO 日期字符串，可选）'),
        endTime: z
            .union([z.number(), z.string()])
            .optional()
            .describe('结束时间（毫秒时间戳或 ISO 日期字符串，可选）'),
        limit: z.number().optional().describe('单页条数，默认 15，最大 50'),
        offset: z.number().optional().describe('翻页偏移量，默认 0'),
    };
}
export function historyContextFields(z) {
    return {
        ...sessionFields(z),
        eventId: z
            .union([
            z.number().int(),
            z
                .string()
                .regex(/^-?\d+$/)
                .refine((value) => Number.isSafeInteger(Number(value))),
        ])
            .optional()
            .describe('来自 qq_search_history 的历史消息 id（eventId）；传入时返回该条前后的对话上下文'),
        messageId: z
            .union([
            z.number().int(),
            z
                .string()
                .regex(/^-?\d+$/)
                .refine((value) => Number.isSafeInteger(Number(value))),
        ])
            .optional()
            .describe('当前 QQ 会话快照的消息 ID，可为负数或数字字符串'),
        before: z.number().optional().describe('锚点前取几条，默认 6，最大 20'),
        after: z.number().optional().describe('锚点后取几条，默认 6，最大 20'),
        beforeId: z.number().optional().describe('不传锚点时按时间轴向前翻页：取 id 小于此值的更早消息'),
        limit: z.number().optional().describe('向前翻页条数，默认 20，最大 50'),
    };
}
export function memoryAppendFields(z) {
    return {
        ...sessionFields(z),
        category: z.enum(['activeTopic', 'pendingThought', 'memberImpression']).describe('记忆类别'),
        content: z.string().describe('记忆内容，例如话题、想说的话、对某人的印象标签'),
        extra: z
            .object({
            target: z.string().optional().describe('memberImpression 时的群友名字/昵称'),
            participants: z.array(z.string()).optional().describe('activeTopic 的参与者列表'),
            pendingQuestion: z.string().optional().describe('activeTopic 里还没问出口的问题'),
            motivation: z.string().optional().describe('pendingThought 的动机，如 curiosity/sociability'),
            expiresAtMs: z.number().optional().describe('pendingThought 过期毫秒数，默认 2 小时'),
        })
            .optional()
            .describe('附加信息'),
    };
}
export function memoryQueryFields(z) {
    return {
        ...sessionFields(z),
        category: z
            .enum(['activeTopic', 'pendingThought', 'memberImpression'])
            .optional()
            .describe('可选：只看某一类记忆'),
    };
}
export function memoryRemoveFields(z) {
    return {
        ...sessionFields(z),
        category: z.enum(['activeTopic', 'pendingThought', 'memberImpression']).describe('记忆类别'),
        content: z.string().optional().describe('要删除的话题/想法原文（memberImpression 不需要）'),
        target: z.string().optional().describe('memberImpression 时要删除的群友名字'),
    };
}
export function memoryClearFields(z) {
    return {
        ...sessionFields(z),
        category: z
            .enum(['activeTopic', 'pendingThought', 'memberImpression'])
            .optional()
            .describe('要清空的类别，缺省清空全部'),
    };
}
export function sendStickerFields(z) {
    return {
        ...sessionFields(z),
        stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）'),
        replyToMessageId: z
            .union([z.number(), z.string()])
            .optional()
            .describe('要引用/回复的消息 id（非零整数，可为负数，可选）'),
        atUserId: z
            .union([z.number(), z.string()])
            .optional()
            .describe('要 @ 的群成员 QQ 号（群聊中可选，私聊不可用）'),
    };
}
export function collectStickerFields(z) {
    return {
        ...sessionFields(z),
        messageId: z
            .string()
            .optional()
            .describe('可选，要收藏的那条群友消息的 messageId 或 seq（与 imageUrl 二选一）'),
        imageIndex: z
            .number()
            .int()
            .min(0)
            .max(20)
            .optional()
            .describe('可选，一条消息含多张图/表情时指定下标，默认 0'),
        imageUrl: z
            .string()
            .optional()
            .describe('可选，要直接收藏的公网 http(s) 图片/GIF 链接（如 web_image_search 返回的 imageUrl）'),
        fallbackUrl: z.string().optional().describe('可选，网图防盗链备用链接（如 thumbUrl）'),
        remark: z.string().optional().describe('简短备注，最多 20 字，例如“好图偷了，兄弟”'),
        tags: z
            .array(z.string())
            .max(12)
            .optional()
            .describe('可选标签数组，如 ["搞笑","无语","猫猫"]，方便以后 qq_list_stickers 检索'),
        usage: z
            .string()
            .max(200)
            .optional()
            .describe('可选，描述表情适用场景；没看到图且不清楚用途时请留空'),
        compress: z.boolean().optional().describe('可选，是否强制压缩缩小尺寸与体积（即使未超限也主动压小）'),
        maxEdge: z
            .number()
            .int()
            .min(128)
            .max(1280)
            .optional()
            .describe('可选，压缩时最大边长（像素），默认静态 512 / 动图 360'),
    };
}
export function remoteTaskFields(z) {
    return {
        taskToken: z
            .string()
            .optional()
            .describe('远程任务会话首包提供的 rtk_* 单次任务专属令牌（主人私聊对话派活时省略）'),
        action: z
            .enum([
            'ask_owner',
            'list_contacts',
            'read_recent',
            'search_history',
            'send_cross_chat',
            'status',
            'dispatch',
            'cancel',
        ])
            .describe('动作类型'),
        key: z.string().optional().describe('主人私聊对话派活/查状态/取消时的当前会话 key'),
        token: z.string().optional().describe('主人私聊会话令牌（CLI 绑定会话可省略）'),
        task: z.string().optional().describe('dispatch 时必填：派发给 AGY 的完整任务目标与上下文摘要'),
        model: z
            .string()
            .optional()
            .describe('dispatch 时可选：指定模型档位（pro/flash/flash_lite 或具体模型名）'),
        fresh: z.boolean().optional().describe('dispatch 时可选：true 强制新开会话，默认 false 智能判断续接'),
        taskId: z.string().optional().describe('dispatch 续派或 cancel/status 时可选：目标任务编号（如 T3）'),
        question: z.string().optional().describe('ask_owner 时必填：向管理员请示的问题'),
        options: z.array(z.string()).max(9).optional().describe('ask_owner 时可选：编号选项列表'),
        timeoutSeconds: z.number().optional().describe('ask_owner 等待秒数，默认 300'),
        target: z.string().optional().describe('目标会话名称或 sessionKey（如 qq:group:123456）'),
        platform: z.enum(['all', 'qq', 'wechat']).optional().describe('平台过滤'),
        kind: z.enum(['all', 'group', 'private']).optional().describe('群聊/私聊过滤'),
        query: z.string().optional().describe('搜索关键词'),
        sender: z.string().optional().describe('按发言人筛选'),
        limit: z.number().optional().describe('返回条数'),
        offset: z.number().optional().describe('分页偏移'),
        message: z.string().optional().describe('send_cross_chat 待发送消息正文'),
    };
}
