import { buildPublicToolFields, sendStickerFields, collectStickerFields, remoteTaskFields, sessionFields, } from '../sensitive.js';
import { z } from 'zod';
export { privateToolScope, isAllowed, evaluateRegistration } from '../sensitive.js';
import { createRuntimeConfig, readTextFileStatCached, getStatCacheSizes } from '../runtime-paths.js';
export { readTextFileStatCached, readJsonFileStatCached, serviceAvailability } from '../runtime-paths.js';
import { fallbackChannel } from '../runtime-paths.js';
/**
 * OneBot MCP 运行时配置 mtimeMs:size 零读盘缓存与本地桥接 HTTP Keep-Alive 通信层
 * (src/onebot-mcp/runtime-config-and-http.js)
 *
 * 解决痛点：
 * 1. 消除每次 qq_send_message 等 MCP 工具调用时对 config.json、console-token、
 *    contacts-cache.json、wechat-id-map.json 的 4~6 次重复同步 readFileSync + JSON.parse；
 * 2. 当磁盘文件被控制台或外部编辑器修改时，statSync (mtimeMs + size) 指纹变化立即 0 延迟热失效；
 * 3. 使用持久化 http.Agent({ keepAlive: true }) 复用本地 127.0.0.1:3120 TCP 连接，降低工具往返延迟。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const bridgeKeepAliveAgent = new http.Agent({
    keepAlive: true,
    maxSockets: 16,
    maxFreeSockets: 8,
    keepAliveMsecs: 30_000,
});
export function detectDefaultBiliAuthActive(cfg, root) {
    if (cfg?.bilibili?.enabled === false)
        return false;
    if (cfg?.bilibili?.ownerMid && String(cfg.bilibili.ownerMid).trim())
        return true;
    try {
        const files = ['bili-credentials.json', 'bili-auth.json', 'bili-cookies.json'];
        return files.some(file => fs.existsSync(path.join(root, 'state', file)));
    }
    catch {
        return false;
    }
}
export function errorText(value, fallback) {
    if (typeof value === 'string' && value.trim())
        return value.trim();
    if (value && typeof value === 'object') {
        try {
            const text = JSON.stringify(value);
            if (text && text !== '{}')
                return text.slice(0, 500);
        }
        catch (cause) {
            fallbackChannel.publish('onebot-mcp.runtime-config-and-http:fallback:errorText.stringify', cause);
        }
        const fields = value;
        const message = fields.message ?? fields.msg ?? fields.error;
        if (typeof message === 'string' && message.trim())
            return message.trim().slice(0, 500);
    }
    if (typeof value === 'number' || typeof value === 'boolean')
        return String(value);
    return fallback;
}
function createAccess(config, rootDir, rawSelfKeyEnv, boundAgentTokenEnv) {
    const { getConfig, getAccess, getOneBotConfig, agentApiBase } = config;
    const consoleTokenPath = path.join(rootDir, 'state', 'console-token');
    const desktopTokenPath = path.join(rootDir, 'state', 'desktop-owner-token');
    function readConsoleToken() {
        const c = getConfig();
        const configured = String(c.consoleToken ?? '').trim();
        if (/^[A-Za-z0-9_-]{16,128}$/.test(configured))
            return configured;
        return readTextFileStatCached(consoleTokenPath, '');
    }
    function readDesktopOwnerToken() {
        if (rawSelfKeyEnv || boundAgentTokenEnv)
            return '';
        return readTextFileStatCached(desktopTokenPath, '');
    }
    function desktopOwnerHeaders() {
        const desktopToken = readDesktopOwnerToken();
        return desktopToken ? { 'x-desktop-token': desktopToken } : {};
    }
    return {
        getAccess,
        getOneBotConfig,
        agentApiBase,
        readConsoleToken,
        readDesktopOwnerToken,
        desktopOwnerHeaders,
    };
}
function createBridgeRequest({ agentApiBase, agentHeaders, }) {
    function requestBridgeHttp(apiPath, init = {}, { maxBytes = 12 * 1024 * 1024, useKeepAlive = true, timeoutLabel = '请求' } = {}) {
        const timeoutMs = Math.max(500, Number(init.timeoutMs) || 15000);
        const url = new URL(`${agentApiBase()}${apiPath}`);
        const hasBody = init.body !== undefined && init.body !== null;
        const bodyBuf = hasBody
            ? Buffer.isBuffer(init.body)
                ? init.body
                : Buffer.from(String(init.body), 'utf8')
            : null;
        const method = init.method || (hasBody ? 'POST' : 'GET');
        const headers = agentHeaders(init.headers);
        if (bodyBuf) {
            headers['content-length'] = bodyBuf.byteLength;
        }
        return new Promise((resolve, reject) => {
            let settled = false;
            let req;
            let res;
            const finish = (error, value = null) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                if (error)
                    reject(error);
                else
                    resolve(value);
            };
            const timer = setTimeout(() => {
                const error = new Error(`${timeoutLabel}超时（${Math.round(timeoutMs / 1000)}s）`);
                finish(error);
                req?.destroy(error);
                res?.destroy();
            }, timeoutMs);
            timer.unref?.();
            try {
                req = http.request({
                    hostname: url.hostname,
                    port: url.port || 80,
                    path: url.pathname + url.search,
                    method,
                    headers,
                    agent: useKeepAlive ? bridgeKeepAliveAgent : false,
                    timeout: 0,
                }, (response) => {
                    res = response;
                    const chunks = [];
                    let size = 0;
                    response.on('data', (chunk) => {
                        if (settled)
                            return;
                        size += chunk.length;
                        if (size > maxBytes) {
                            finish(new Error(`${timeoutLabel}响应体过大，已中止`));
                            response.destroy();
                            return;
                        }
                        chunks.push(chunk);
                    });
                    response.on('error', (error) => finish(error));
                    response.on('aborted', () => finish(new Error(`${timeoutLabel}响应中断`)));
                    response.on('close', () => {
                        if (!response.complete)
                            finish(new Error(`${timeoutLabel}响应中断`));
                    });
                    response.on('end', () => {
                        if (settled)
                            return;
                        let parsed = null;
                        try {
                            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                        }
                        catch {
                            parsed = null;
                        }
                        const status = response.statusCode || 0;
                        const hint = typeof parsed?.hint === 'string' ? parsed.hint.trim() : '';
                        const withHint = (baseMsg) => hint && !baseMsg.includes(hint) ? `${baseMsg}（${hint}）` : baseMsg;
                        if (status < 200 || status >= 300) {
                            finish(new Error(withHint(errorText(parsed?.error, `桥接 API HTTP ${status}`))));
                            return;
                        }
                        if (parsed && typeof parsed === 'object' && parsed.ok === false) {
                            finish(new Error(withHint(errorText(parsed.error, '桥接 API 返回 ok:false（未说明原因）'))));
                            return;
                        }
                        finish(null, parsed);
                    });
                });
                req.on('error', (error) => finish(error));
                if (bodyBuf)
                    req.end(bodyBuf);
                else
                    req.end();
            }
            catch (error) {
                finish(error);
                req?.destroy();
            }
        });
    }
    return requestBridgeHttp;
}
export function createMcpRuntimeHttp({ rootDir, rawSelfKeyEnv = '', boundAgentTokenEnv = '' }) {
    const config = createRuntimeConfig(rootDir);
    const { getConfig, resolveOwnerWechatUidForMcp } = config;
    const access = createAccess(config, rootDir, rawSelfKeyEnv, boundAgentTokenEnv);
    const { getAccess, getOneBotConfig, agentApiBase, readConsoleToken, readDesktopOwnerToken, desktopOwnerHeaders, } = access;
    function agentHeaders(extra = {}) {
        const consoleToken = readConsoleToken();
        const extraObj = extra && typeof extra === 'object' ? { ...extra } : {};
        const explicitAgentTok = String(extraObj['x-agent-token'] ?? '').trim();
        const effectiveAgentTok = explicitAgentTok || (rawSelfKeyEnv ? boundAgentTokenEnv : '');
        const headers = {
            'content-type': 'application/json',
            ...(consoleToken ? { 'x-console-token': consoleToken } : {}),
            ...(rawSelfKeyEnv ? { 'x-agent-self-key': rawSelfKeyEnv } : {}),
            ...extraObj,
            ...(effectiveAgentTok && !explicitAgentTok ? { 'x-agent-token': effectiveAgentTok } : {}),
            'x-agent-call': '1',
        };
        return headers;
    }
    const requestBridgeHttp = createBridgeRequest({ agentApiBase, agentHeaders });
    function agentApi(apiPath, init = {}) {
        return requestBridgeHttp(apiPath, init, {
            maxBytes: 16 * 1024 * 1024,
            useKeepAlive: true,
            timeoutLabel: '桥接请求',
        });
    }
    function agentApiLongPoll(apiPath, init = {}) {
        return requestBridgeHttp(apiPath, init, {
            maxBytes: 4 * 1024 * 1024,
            useKeepAlive: false,
            timeoutLabel: '等待',
        });
    }
    async function onebot(action, params = {}) {
        const consoleToken = readConsoleToken();
        if (consoleToken) {
            try {
                const proxyBody = await requestBridgeHttp('/api/onebot/proxy', {
                    method: 'POST',
                    headers: { 'x-console-token': consoleToken },
                    body: JSON.stringify({ action, params }),
                    timeoutMs: 15000,
                });
                if (proxyBody?.ok)
                    return proxyBody.data;
            }
            catch (proxyErr) {
                if (!getOneBotConfig().httpUrl)
                    throw proxyErr;
            }
        }
        const { httpUrl, token } = getOneBotConfig();
        if (!httpUrl) {
            throw new Error(`OneBot 尚未连接（无法执行 ${action}），请在控制台「机器人接入」页检查连接状态`);
        }
        const res = await fetch(`${httpUrl}/${action}`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                ...(token ? { authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify(params),
            signal: AbortSignal.timeout(15000),
        });
        if (!res.ok) {
            const hint = res.status === 426
                ? '；HTTP 426 通常表示 httpUrl 指向了 WebSocket 端口，请检查 config.json 的 onebot.httpUrl'
                : '';
            throw new Error(`HTTP ${res.status}${hint}`);
        }
        const body = await res.json();
        if (body.status !== 'ok' || body.retcode !== 0) {
            throw new Error(`OneBot ${action} 失败: retcode=${body.retcode} ${body.wording ?? ''}`);
        }
        return body.data;
    }
    return {
        getConfig,
        resolveOwnerWechatUidForMcp,
        getAccess,
        getOneBotConfig,
        agentApiBase,
        readConsoleToken,
        readDesktopOwnerToken,
        desktopOwnerHeaders,
        agentHeaders,
        agentApi,
        agentApiLongPoll,
        onebot,
        getStatCacheSizes,
    };
}
export function unquoteJsonString(value) {
    if (typeof value !== 'string')
        return value;
    const t = value.trim();
    if (t.startsWith('"')) {
        try {
            const parsed = JSON.parse(t);
            if (typeof parsed === 'string')
                return parsed;
        }
        catch (cause) {
            fallbackChannel.publish('mcp-onebot-safe:lookup:unquoteJsonString.parse', cause);
        }
    }
    return value;
}
export function publicToolFields(name, schema, isClientLsSlim, aliases) {
    return buildPublicToolFields(z, name, schema, isClientLsSlim, aliases);
}
function toolFailure(label, error) {
    return {
        content: [{ type: 'text', text: `${label}${error?.message ?? error}` }],
        isError: true,
    };
}
export function registerStickerImages({ cfg, server, agentApi, errorText, serializeModelData }) {
    if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.getStickerImage !== false) {
        server.tool('qq_get_sticker_image', '获取指定收藏表情的图片内容并直接以图像返回给模型（视觉模型可“看懂”）。当 qq_list_stickers 返回的表情 desc/localNote 为空、或你想确认表情实际长什么样时调用。stickerId 可用 qq_list_stickers 返回的 id / md5 / url。动图表情是单张连续画面，按从左到右、从上到下理解动作，回复与备注禁止提及六格、几格、拼图、网格或抽帧。体积过大时会自动缩放，说明里会给出原始尺寸。', {
            ...sessionFields(z),
            stickerId: z.string().describe('表情标识：emoji_id / md5 / 图片 URL（来自 qq_list_stickers）'),
        }, async ({ key, token, stickerId }) => {
            try {
                const q = new URLSearchParams({ key, stickerId: String(stickerId) });
                const data = await agentApi(`/api/socialV2/sticker-image?${q.toString()}`, {
                    headers: { 'x-agent-token': token },
                    timeoutMs: 180000,
                });
                if (!data?.image?.data || !data?.image?.mimeType) {
                    return {
                        content: [{ type: 'text', text: `表情没有可返回的图片：${errorText(data?.error, '未知')}` }],
                        isError: true,
                    };
                }
                const content = [
                    {
                        type: 'text',
                        text: `表情 ${data.sticker?.id || stickerId}${data.sticker?.desc ? '（备注：' + data.sticker.desc + '）' : ''} 的图片内容：${data.note ? '（' + data.note + '）' : ''}`,
                    },
                    { type: 'image', mimeType: data.image.mimeType, data: data.image.data },
                ];
                return { content };
            }
            catch (error) {
                return toolFailure('获取表情图片失败：', error);
            }
        });
    }
    if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.sendSticker !== false) {
        server.tool('qq_send_sticker', '在指定会话发送一张表情包（支持内置 local:gemini-neko/...、local:hakimi/...、local:gemini-flash/... 共 206 张贴图，以及 QQ 收藏表情）。stickerId 直接传 qq_list_stickers 或唤醒提示【可用表情包】里的 id。注意：一条消息只能是一张表情，不能在同一气泡里附带文字；想说的话请先用 qq_send_message / qq_reply 作为单独气泡发送，再单独发这张表情。需要引用/点名时可用 replyToMessageId / atUserId（群聊）。真人偶尔用表情包很自然，但别刷屏。', sendStickerFields(z), async ({ key, token, stickerId, replyToMessageId, atUserId }) => {
            try {
                const data = await agentApi('/api/socialV2/send-sticker', {
                    method: 'POST',
                    body: JSON.stringify({
                        key,
                        stickerId: String(stickerId),
                        replyToMessageId,
                        atUserId: atUserId ?? null,
                    }),
                    headers: { 'x-agent-token': token },
                    timeoutMs: 300000,
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return toolFailure('发送表情失败：', error);
            }
        });
    }
}
export function registerStickerCollect({ cfg, server, agentApi, serializeModelData }) {
    if (cfg.socialV2?.sticker?.enabled !== false && cfg.socialV2?.tools?.collectSticker !== false) {
        server.tool('qq_collect_sticker', '收藏表情/大图/动图或搜到的网图到你的表情库，并写简短备注与标签。支持两种来源：① 传 messageId（来自 qq_get_unread_messages / qq_get_recent_messages）及可选 imageIndex，收藏群友发来的图或 GIF；② 直接传公网 imageUrl（及可选 fallbackUrl），把 web_image_search 搜到的好图直接存成常用表情。超大静态图或动态 GIF 会自动无损/有损压缩并完整保留动画；当 QQ 官方收藏失败或不支持时会自动保底存入本地表情库，立即在 qq_list_stickers / qq_send_sticker 中可用。也可显式传 compress=true 主动压缩。', collectStickerFields(z), async ({ key, token, messageId, imageIndex, imageUrl, fallbackUrl, remark, tags, usage, compress, maxEdge, }) => {
            try {
                const cleanMsg = messageId !== undefined && messageId !== null ? String(messageId).trim() : '';
                const cleanUrl = imageUrl !== undefined && imageUrl !== null ? String(imageUrl).trim() : '';
                if (!cleanMsg && !cleanUrl) {
                    return {
                        content: [{ type: 'text', text: '收藏表情失败：必须提供 messageId 或 imageUrl 之一' }],
                        isError: true,
                    };
                }
                const payload = { key, remark: remark || '' };
                if (cleanMsg)
                    payload.messageId = cleanMsg;
                if (imageIndex !== undefined && imageIndex !== null)
                    payload.imageIndex = imageIndex;
                if (cleanUrl)
                    payload.imageUrl = cleanUrl;
                if (fallbackUrl)
                    payload.fallbackUrl = String(fallbackUrl).trim();
                if (Array.isArray(tags) && tags.length)
                    payload.tags = tags;
                if (usage)
                    payload.usage = usage;
                if (compress === true)
                    payload.compress = true;
                if (maxEdge)
                    payload.maxEdge = maxEdge;
                const data = await agentApi('/api/socialV2/collect-sticker', {
                    method: 'POST',
                    body: JSON.stringify(payload),
                    headers: { 'x-agent-token': token },
                    timeoutMs: 90000,
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return toolFailure('收藏表情失败：', error);
            }
        });
    }
}
export function registerTabletop({ cfg, server, agentApi, serializeModelData }) {
    if (cfg.socialV2?.tools?.trpgDice !== false && cfg.socialV2?.trpg?.allowAiTools !== false) {
        server.tool('qq_roll_dice', '在群聊或跑团带团（KP/DM）时调用系统真随机掷骰引擎（如 1d100、3d6+2、2d20kh1、b1、p1），严禁模型自行编造骰点结果！可选传 target 自动按 CoC 7 版判定大成功/极难/困难/成功/失败/大失败，传 announce=true 可直接把规范骰点结果发进群。', {
            ...sessionFields(z),
            expr: z.string().default('1d100').describe('骰子表达式，如 1d100、3d6+2、2d20kh1、b1、p1'),
            target: z
                .number()
                .int()
                .min(0)
                .max(999)
                .optional()
                .describe('可选：CoC 技能/属性目标值（传入后自动输出成功等级判定）'),
            reason: z.string().max(120).optional().describe('可选：掷骰检定原因（如 侦查检定 / SAN 损失）'),
            announce: z
                .boolean()
                .optional()
                .describe('可选：为 true 时直接将带🎲格式的权威结果发送到群内（暗骰 hidden=true 时不广播）'),
            hidden: z.boolean().optional().describe('可选：是否为 KP 暗骰（仅返回给模型自己，不公屏广播）'),
        }, async ({ key, token, expr, target, reason, announce, hidden }) => {
            try {
                const data = await agentApi('/api/socialV2/trpg/roll', {
                    method: 'POST',
                    body: JSON.stringify({ key, token, expr, target, reason, announce, hidden }),
                    headers: { 'x-agent-token': token },
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return toolFailure('真随机掷骰失败：', error);
            }
        });
        server.tool('qq_trpg_sheet', '读取或更新当前群聊玩家的跑团人物卡、推进战斗先攻顺位或从海豹牌堆抽牌（在当 KP/DM 扣除玩家 HP/SAN/MP、查看技能数值、推进先攻回合或抽取线索/遭遇牌时调用）。', {
            ...sessionFields(z),
            action: z
                .enum(['get', 'list', 'set', 'adjust', 'init_list', 'init_next', 'init_clear', 'draw_deck'])
                .describe('操作类型：get 查单人卡 / list 列全群卡 / set 设属性 / adjust 增减属性(如 hp 减 -1d6) / init_list 查先攻 / init_next 推进下一位先攻回合 / init_clear 清先攻 / draw_deck 抽海豹牌堆'),
            userId: z.string().optional().describe('玩家 QQ/数字 ID（get/set/adjust 必填）'),
            playerName: z.string().optional().describe('可选：玩家或抽牌人名称'),
            attr: z.string().optional().describe('adjust 模式下的属性名（如 hp, san, mp, 侦查）'),
            delta: z.string().optional().describe('adjust 模式下的增减表达式（如 -2、+3、-1d6）'),
            attrs: z
                .record(z.string(), z.number())
                .optional()
                .describe('set 模式下的属性键值对象（如 { hp: 12, san: 60 }）'),
            deckName: z
                .string()
                .optional()
                .describe('draw_deck 模式下的海豹牌堆名（如 调查线索 / 塔罗牌，留空则返回可用公开牌组列表）'),
            count: z.number().int().min(1).max(10).optional().describe('draw_deck 抽取次数（1~10，默认 1）'),
            announce: z
                .boolean()
                .optional()
                .describe('可选：为 true 时将抽牌、先攻推进或属性变更播报至群公屏并记入跑团日志'),
            hidden: z
                .boolean()
                .optional()
                .describe('可选：draw_deck 是否为 KP 暗抽（true 时仅返回给模型，不发公屏）'),
        }, async ({ key, token, action, userId, playerName, attr, delta, attrs, deckName, count, announce, hidden, }) => {
            try {
                const data = await agentApi('/api/socialV2/trpg/sheet', {
                    method: 'POST',
                    body: JSON.stringify({
                        key,
                        token,
                        action,
                        userId,
                        playerName,
                        attr,
                        delta,
                        attrs,
                        deckName,
                        count,
                        announce,
                        hidden,
                    }),
                    headers: { 'x-agent-token': token },
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return toolFailure('人物卡操作失败：', error);
            }
        });
    }
}
export function registerVoice({ cfg, server, agentApi, serializeModelData }) {
    if (cfg.socialV2?.voice?.enabled !== false && cfg.socialV2?.tools?.sendVoice !== false) {
        server.tool('qq_send_voice', '在指定会话发一条 QQ 语音（把语音库里准备好的音频当语音条发出去）。voice 传 qq_list_voices 返回的 name（文件名，可带子目录），也可以直接传语音库里的文件名（不带扩展名也能匹配）。注意：① 只能发语音库（数据目录 audio/）里的文件，不能发任意本地路径，也不能发 URL/base64；② 受时长与频率上限约束（见 qq_list_voices 的 limits），超限会被拒绝；③ 语音是「开口说话」的强表达，别滥用，闲聊里偶尔发一条即可；④ 返回的 verified=true 表示已经用 get_msg 回读到这条消息的 record 段（语音确实落地了）—— 只有 verified=true 才能对用户说你发了语音；⑤ readback 只对「收到的」语音有意义（QQ 会转写别人的语音），自己发的语音一般拿不到转写文本，默认关闭，别依赖它。', {
            ...sessionFields(z),
            voice: z
                .string()
                .describe('语音库里的文件名（来自 qq_list_voices 的 name，可带子目录/可省略扩展名）'),
            label: z.string().optional().describe('可选：写进会话记录里的说明，如「说了句晚安」'),
            verify: z.boolean().optional().describe('是否回读校验语音已落地（默认 true，建议保持开启）'),
            readback: z
                .boolean()
                .optional()
                .describe('是否额外索取 QQ 转写文本（自己发的语音通常没有，默认 false）'),
        }, async ({ key, token, voice, label, verify, readback }) => {
            try {
                const data = await agentApi('/api/socialV2/send-voice', {
                    method: 'POST',
                    body: JSON.stringify({
                        key,
                        voice: String(voice),
                        label: label || '',
                        verify: verify !== false,
                        readback: readback === true,
                        token,
                    }),
                    headers: { 'x-agent-token': token },
                    timeoutMs: 300000,
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return toolFailure('发送语音失败：', error);
            }
        });
        server.tool('qq_list_voices', '查看可用的语音库（数据目录 audio/ 里准备好的音频文件）：文件名、时长、大小。想发语音前先调用这个看有哪些能发（名字用返回的 name）。返回里 limits 是时长/体积/频率上限。语音库里没有合适内容时不要硬发，也不要假装发了语音。', {
            ...sessionFields(z),
            probe: z.boolean().optional().describe('是否逐个探测时长（默认 true；文件多时可传 false 加快）'),
        }, async ({ key, token, probe }) => {
            try {
                const q = new URLSearchParams({ key });
                if (probe === false)
                    q.set('probe', '0');
                const data = await agentApi(`/api/socialV2/voices?${q.toString()}`, {
                    headers: { 'x-agent-token': token },
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return toolFailure('获取语音库失败：', error);
            }
        });
    }
}
export function registerSelfImages({ cfg, server, agentApi, errorText, serializeModelData }) {
    if (cfg.socialV2?.tools?.getSelfImage !== false) {
        server.tool('qq_get_self_image', '查看你自己的默认 Q 版形象图片（Gemini 猫猫形象）。当你被问“你长什么样/发张自拍/你是什么形象”时，可以调用这个工具看自己的样子；返回的图片会直接进入你的视觉上下文。', {
            ...sessionFields(z),
        }, async ({ key, token }) => {
            try {
                const q = new URLSearchParams({ key });
                const data = await agentApi(`/api/socialV2/self-image?${q.toString()}`, {
                    headers: { 'x-agent-token': token },
                });
                if (!data?.image?.data || !data?.image?.mimeType) {
                    return {
                        content: [{ type: 'text', text: `没有可返回的形象图片：${errorText(data?.error, '未知')}` }],
                        isError: true,
                    };
                }
                return {
                    content: [
                        { type: 'text', text: '这是你的默认 Q 版形象：' },
                        { type: 'image', mimeType: data.image.mimeType, data: data.image.data },
                    ],
                };
            }
            catch (error) {
                return toolFailure('获取形象图片失败：', error);
            }
        });
    }
    if (cfg.socialV2?.tools?.sendSelfImage !== false) {
        server.tool('qq_send_self_image', '把你自己的形象照（自拍）发到当前会话。只在别人明确要你发照片/自拍/看看你长什么样时用，别主动发。一次会话别连发多张。发送后不要再用文字描述这张照片，让图片自己说话。', {
            ...sessionFields(z),
        }, async ({ key, token }) => {
            try {
                const data = await agentApi('/api/socialV2/send-self-image', {
                    method: 'POST',
                    body: JSON.stringify({ key }),
                    headers: { 'x-agent-token': token },
                    timeoutMs: 120000,
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return toolFailure('发送形象图片失败：', error);
            }
        });
    }
    if (cfg.socialV2?.tools?.sendGeneratedImage !== false) {
        server.tool('qq_send_generated_image', '把刚用谷歌内置生图工具（invoke_subagent TypeName="image-generator"）画好的本地图片发到当前 QQ 会话。只能发送本次生成的图片路径；同一轮别连续画多张刷屏。如需随图配文请传 caption 参数，或在发图后另调 qq_send_message。', {
            key: z
                .string()
                .describe('会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID（原样透传唤醒消息里的会话 key）'),
            previewOnly: z
                .boolean()
                .optional()
                .describe('设为 true 仅回看本会话十分钟内生成的图片，不发消息；确认后再用原路径发送'),
            imagePath: z
                .string()
                .describe('生图工具返回的本地图片绝对路径（位于 ~/.gemini/{antigravity,antigravity-cli}/brain/ 下）'),
            token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）'),
            caption: z
                .string()
                .max(500)
                .optional()
                .describe('可选，发图成功后顺带发送的一句简短配文，避免只发图没说话'),
            replyToMessageId: z
                .union([z.string(), z.number()])
                .optional()
                .describe('可选，引用/回复某条消息的 messageId'),
            atUserId: z.union([z.string(), z.number()]).optional().describe('可选，顺便 @ 某位群友的 QQ 号'),
        }, async ({ key, imagePath, token, caption, replyToMessageId, atUserId, previewOnly }) => {
            try {
                // Older bridges must reject previews rather than interpreting them as sends.
                const body = previewOnly
                    ? { key, previewPath: imagePath, previewOnly: true }
                    : { key, imagePath };
                if (!previewOnly && typeof caption === 'string' && caption.trim() !== '') {
                    body.caption = caption.trim();
                }
                if (replyToMessageId !== undefined &&
                    replyToMessageId !== null &&
                    String(replyToMessageId).trim() !== '') {
                    body.replyToMessageId = String(replyToMessageId).trim();
                }
                if (atUserId !== undefined && atUserId !== null && String(atUserId).trim() !== '') {
                    body.atUserId = String(atUserId).trim();
                }
                const data = await agentApi('/api/socialV2/send-generated-image', {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers: { 'x-agent-token': token },
                    timeoutMs: 120000,
                });
                if (previewOnly && data?.previewOnly && data.data) {
                    return { content: [{ type: 'image', data: data.data, mimeType: data.mimeType }] };
                }
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return toolFailure('发送生成图片失败：', error);
            }
        });
    }
}
export function registerMusicRead({ server, agentApi, serializeModelData }) {
    server.tool('music_listen', '收听并解析网易云音乐或 QQ 音乐歌曲（只读；必传 token，无需传 key）。支持传入网易云/QQ音乐长链、短链、消息里的 [音乐分享 | ...] 卡片文本、163:歌曲ID、qq:songmid 或歌名关键词。返回歌名、歌手、专辑、双语时间轴歌词、热门评论、专辑封面图，以及经 FFmpeg 转码压缩的受控完整或指定时长 MP3 路径 audio.filePath；当 audio.available 为 true 时，务必紧接着调用内置 read_file(Path=audio.filePath) 原生收听旋律、乐器编曲、节奏与歌手唱腔情绪！', {
        target: z
            .string()
            .min(1)
            .max(600)
            .describe('网易云音乐或 QQ 音乐链接、短链、音乐分享卡片文本、163:歌曲ID、qq:songmid，或“歌名 歌手”关键词'),
        audioUrl: z
            .string()
            .max(500)
            .optional()
            .describe('可选：若消息卡片中带有「音源直链: ...」，原样传入可直接拉取签名音频流'),
        startSec: z
            .number()
            .min(0)
            .max(3600)
            .optional()
            .describe('可选：指定从第几秒开始收听（整首不设限模式下默认从 0 秒前奏听起；截取模式下不填则自动切入人声/副歌段）'),
        clipSec: z
            .number()
            .int()
            .min(0)
            .max(1800)
            .optional()
            .describe('可选：收听时长秒数（传 0 表示不设限完整收听整首歌，或传 15~1800 秒按需截取；不传则按控制台默认配置收听）'),
        includeCover: z.boolean().optional().describe('是否附带专辑封面图片块，默认 true'),
        token: z.string().optional().describe('当前会话令牌'),
    }, async ({ target, audioUrl, startSec, clipSec, includeCover = true, token = '' }) => {
        try {
            const q = new URLSearchParams({ target: String(target || '') });
            if (audioUrl)
                q.set('audioUrl', String(audioUrl));
            if (startSec !== undefined)
                q.set('startSec', String(startSec));
            if (clipSec !== undefined)
                q.set('clipSec', String(clipSec));
            if (includeCover === false)
                q.set('cover', '0');
            const tok = String(token || '').trim();
            const data = await agentApi(`/api/music/agent/listen?${q.toString()}`, {
                timeoutMs: 60000,
                ...(tok ? { headers: { 'x-agent-token': tok } } : {}),
            });
            const coverObj = data?.cover && typeof data.cover === 'object' ? data.cover : null;
            const textPayload = { ...data };
            if (coverObj) {
                textPayload.cover = { mimeType: coverObj.mimeType, bytes: coverObj.bytes };
            }
            const content = [
                { type: 'text', text: serializeModelData(textPayload) },
            ];
            if (coverObj?.base64 && coverObj?.mimeType) {
                content.push({
                    type: 'image',
                    mimeType: coverObj.mimeType,
                    data: coverObj.base64,
                });
            }
            return { content };
        }
        catch (error) {
            return toolFailure('听歌解析失败：', error);
        }
    });
    server.tool('music_search', '在网易云音乐与 QQ 音乐中搜索歌曲（只读；必传 token，无需传 key），返回候选曲目列表（含平台、歌曲 ID、歌手、专辑、时长、是否 VIP 与分享链接）。', {
        query: z.string().min(1).max(120).describe('搜歌关键词，如“晴天 周杰伦”或歌词片段'),
        platform: z
            .enum(['auto', 'netease', 'qq'])
            .optional()
            .describe('搜索平台：auto（默认双平台聚合，免费可播曲优先）、netease（网易云）、qq（QQ音乐）'),
        limit: z.number().int().min(1).max(12).optional().describe('返回条数，默认 6'),
        token: z.string().optional().describe('当前会话令牌'),
    }, async ({ query, platform = 'auto', limit = 6, token = '' }) => {
        try {
            const q = new URLSearchParams({
                query: String(query || ''),
                platform: String(platform || 'auto'),
                limit: String(limit),
            });
            const tok = String(token || '').trim();
            const data = await agentApi(`/api/music/agent/search?${q.toString()}`, {
                timeoutMs: 25000,
                ...(tok ? { headers: { 'x-agent-token': tok } } : {}),
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return toolFailure('搜歌失败：', error);
        }
    });
}
export function registerShare({ server, resolveBoundKey, canonicalKey, agentApi, serializeModelData, }) {
    server.tool('qq_share_music', '在当前聊天中分享网易云音乐或 QQ 音乐。QQ 聊天分享 QQ 音乐默认发歌曲链接，避免接收端卡片无法展示，可选附带一句推歌短评与 throughSeq 一步标读收尾。', {
        key: z.string().describe('当前会话 key，格式 qq:group:群号、qq:private:QQ号 或 wechat:group:ID'),
        token: z.string().describe('当前会话令牌'),
        target: z
            .string()
            .min(1)
            .max(300)
            .describe('直接传“歌名 歌手”关键词（会自动搜索最佳曲目），或传网易云/QQ音乐链接、163:歌曲ID、qq:songmid'),
        platform: z
            .enum(['auto', 'netease', 'qq'])
            .optional()
            .describe('优先平台：auto（默认优先选非 VIP 可直播版本）、netease、qq'),
        format: z.enum(['auto', 'link', 'card']).optional().describe('默认 auto。明确要求卡片时用 card，提示版本过低时用 link'),
        comment: z
            .string()
            .max(200)
            .optional()
            .describe('可选：随音乐卡片一起发出的简短推歌话语（无需再额外调用 qq_send_message）'),
        throughSeq: z
            .number()
            .int()
            .positive()
            .optional()
            .describe('可选：传入本次快照的 readThroughSeq 一步完成已读收尾'),
    }, async ({ key, token, target, platform, format, comment, throughSeq }) => {
        try {
            const payload = {
                key: resolveBoundKey(key) || canonicalKey(key),
                target,
            };
            if (platform !== undefined)
                payload.platform = platform;
            if (format !== undefined)
                payload.format = format;
            if (comment !== undefined)
                payload.comment = comment;
            if (throughSeq !== undefined)
                payload.throughSeq = throughSeq;
            const data = await agentApi('/api/music/agent/share', {
                method: 'POST',
                headers: { 'x-agent-token': token },
                body: JSON.stringify(payload),
                timeoutMs: 35000,
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return toolFailure('分享音乐卡片失败：', error);
        }
    });
}
export function registerRemote({ server, getConfig, RAW_SELF_KEY_ENV, agentApi, serializeModelData, }) {
    server.tool('qq_remote_task', '【远程派活工具】1) /agy 远程任务会话凭 taskToken(rtk_*) 调用 ask_owner / list_contacts / read_recent / search_history / send_cross_chat / status；2) 仅主人私聊会话在对话中可凭会话 key+token 调用 dispatch（直接派发或续派后台任务）/ status（查任务进度）/ cancel（中止运行中任务）。群聊与非主人会话严禁调用。', remoteTaskFields(z), async (args = {}) => {
        if (getConfig()?.remoteTask?.enabled !== true) {
            return {
                content: [
                    {
                        type: 'text',
                        text: '物理关闭拦截：远程派活总开关当前处于关闭状态，请在控制台「访问与安全」开启后再使用',
                    },
                ],
                isError: true,
            };
        }
        const cleanToken = String(args.taskToken ?? '').trim();
        const isOwnerChatAction = !cleanToken && ['dispatch', 'cancel', 'status'].includes(String(args.action || ''));
        if (isOwnerChatAction) {
            const targetKey = String(args.key || RAW_SELF_KEY_ENV || '').trim();
            if (!targetKey || /(?:^|:)group:/i.test(targetKey)) {
                return {
                    content: [{ type: 'text', text: '会话越权拒绝：对话中直接派活仅限主人私聊会话使用' }],
                    isError: true,
                };
            }
            const agentTok = String(args.token || process.env.QQ_BRIDGE_AGENT_TOKEN || '').trim();
            try {
                const data = await agentApi('/api/remote-task/agent/owner-chat', {
                    method: 'POST',
                    headers: agentTok ? { 'x-agent-token': agentTok } : {},
                    body: JSON.stringify({ ...args, key: targetKey, token: agentTok }),
                    timeoutMs: 20_000,
                });
                return { content: [{ type: 'text', text: serializeModelData(data) }] };
            }
            catch (error) {
                return toolFailure('对话派活失败：', error);
            }
        }
        if (RAW_SELF_KEY_ENV) {
            return {
                content: [
                    {
                        type: 'text',
                        text: '会话越权拒绝：普通 QQ/B站 聊天会话禁止调用远程派活专属工具 qq_remote_task',
                    },
                ],
                isError: true,
            };
        }
        if (!cleanToken.startsWith('rtk_')) {
            return {
                content: [{ type: 'text', text: '未授权：缺少有效的 rtk_* 远程任务令牌 (taskToken)' }],
                isError: true,
            };
        }
        try {
            const waitSec = Math.min(600, Math.max(15, Number(args.timeoutSeconds) || 300));
            const timeoutMs = args.action === 'ask_owner' || args.action === 'send_cross_chat' ? (waitSec + 15) * 1000 : 15_000;
            const data = await agentApi('/api/remote-task/agent/call', {
                method: 'POST',
                headers: { 'x-remote-task-token': cleanToken },
                body: JSON.stringify(args),
                timeoutMs,
            });
            return { content: [{ type: 'text', text: serializeModelData(data) }] };
        }
        catch (error) {
            return toolFailure('远程任务工具调用失败：', error);
        }
    });
}
