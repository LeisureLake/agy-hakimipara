import { fallbackChannel } from '../runtime-error-telemetry.js';
/**
 * 统一路由鉴权、跨会话作用域校验与扩展受控语音投递票据守卫 (src/routes/route-guards.js)
 *
 * 设计目标：
 * 1. 收敛 src/routes/*.js 中重复手写的 isPlainObj、回环检测、x-agent-token / x-agent-call 校验与 POST body.key 跨会话作用域校验；
 * 2. 为外部进程/沙箱扩展（如 #254 sing-cover v1.0.4、fluidsynth-composer）提供绑定触发 sessionKey 的一次性 HMAC 投递票据，
 *    使异步合成音频统一回调宿主受控发声接口（自动继承白名单、静默时段、群配额与发送链串行化），彻底消除插件侧明文 OneBot Token 直连旁路。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateRouteSessionTarget } from '../platform-key.js';
const DEFAULT_TICKET_HMAC_BUF = crypto.randomBytes(32);
const CONSUMED_TICKET_JTIS = new Map(); // jti -> expiresAtMs
const MAX_CONSUMED_TICKET_CACHE = 2048;
const DEFAULT_TICKET_TTL_MS = 8 * 60_000; // 覆盖外部翻唱引擎最长 300s 合成周期并留余量
export function isPlainObj(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}
export function checkLoopbackRequest(req, isLoopback) {
    if (typeof isLoopback === 'boolean')
        return isLoopback;
    const addr = String(req?.socket?.remoteAddress || '')
        .trim()
        .toLowerCase();
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}
function resolveCanonicalKey(rawKey, ctx) {
    const k = String(rawKey ?? '').trim();
    if (!k)
        return '';
    return typeof ctx?.canonicalV2Key === 'function' ? ctx.canonicalV2Key(k) || k : k;
}
/**
 * 校验 POST 路由 JSON Body 中的目标会话 key 是否越出当前 x-agent-token 绑定的会话作用域。
 * 补齐 console-server-runtime 中间件层仅能读取 URL Query `key` 的盲区。
 */
export function evaluateAgentPostBodyScope(req, bodyKey, ctx) {
    const rawTok = req?.headers?.['x-agent-token'];
    if (rawTok === undefined)
        return { allowed: true };
    const tok = String(rawTok).trim();
    const cleanBodyKey = resolveCanonicalKey(bodyKey, ctx);
    if (!tok || !cleanBodyKey) {
        return { allowed: false, status: 403, error: 'agent token 无效或缺少绑定会话 key' };
    }
    if (typeof ctx?.resolveAgentTokenIdentity === 'function') {
        const ident = ctx.resolveAgentTokenIdentity(tok);
        if (!ident?.key) {
            return { allowed: false, status: 403, error: 'agent token 无效或已过期' };
        }
        const boundCanon = resolveCanonicalKey(ident.key, ctx);
        if (boundCanon !== cleanBodyKey) {
            return {
                allowed: false,
                status: 403,
                code: 'cross_session_denied',
                error: `跨会话越权拦截：当前令牌绑定 ${boundCanon}，禁止操作 ${cleanBodyKey}`,
            };
        }
    }
    if (typeof ctx?.agentTokenOk === 'function' && !ctx.agentTokenOk(cleanBodyKey, tok)) {
        return { allowed: false, status: 403, error: 'agent token 无效或与目标会话不匹配' };
    }
    return { allowed: true, canonicalKey: cleanBodyKey };
}
/**
 * 统一校验 /api/music/agent/* 与 /api/ncm/agent/* 等内部智能体路由调用方身份。
 */
export function verifyAgentRouteAuth(req, ctx, { key = '' } = {}) {
    const rawTok = req?.headers?.['x-agent-token'];
    const hasAgentCallHeader = req?.headers?.['x-agent-call'] !== undefined;
    const cleanKey = resolveCanonicalKey(key, ctx);
    if (rawTok !== undefined) {
        const tok = String(rawTok).trim();
        if (!tok) {
            return { ok: false, status: 403, error: 'agent token 不能为空' };
        }
        if (cleanKey) {
            const scopeRes = evaluateAgentPostBodyScope(req, cleanKey, ctx);
            if (!scopeRes.allowed) {
                return { ok: false, status: scopeRes.status || 403, error: scopeRes.error, code: scopeRes.code };
            }
            return { ok: true, canonicalKey: cleanKey };
        }
        if (typeof ctx?.resolveAgentTokenIdentity === 'function') {
            const ident = ctx.resolveAgentTokenIdentity(tok);
            if (!ident?.key) {
                return { ok: false, status: 403, error: 'agent token 无效或已过期' };
            }
            return { ok: true, canonicalKey: resolveCanonicalKey(ident.key, ctx) };
        }
        // 最小化单元测试 Mock（未注入 resolveAgentTokenIdentity 且路由无需 key，如 music_listen/search）
        return { ok: true, canonicalKey: '' };
    }
    if (hasAgentCallHeader) {
        if (ctx?.isCliProcessIdentityBound?.() === true) {
            return { ok: true, canonicalKey: cleanKey };
        }
        return { ok: false, status: 403, error: '智能体调用必须提供有效 agent token 与绑定会话 key' };
    }
    // 生产环境（已注入 resolveAgentTokenIdentity）：禁止未携带 x-agent-token 的非管理员请求裸调 agent 写接口
    if (typeof ctx?.resolveAgentTokenIdentity === 'function') {
        if (typeof ctx?.isConsoleAdminRequest === 'function' && ctx.isConsoleAdminRequest(req)) {
            return { ok: true, canonicalKey: cleanKey };
        }
        return { ok: false, status: 403, error: '缺少有效会话令牌 (x-agent-token)' };
    }
    return { ok: true, canonicalKey: cleanKey };
}
function getTicketHmacBuffer(hmacKeyOverride) {
    if (Buffer.isBuffer(hmacKeyOverride) && hmacKeyOverride.length >= 16)
        return hmacKeyOverride;
    if (typeof hmacKeyOverride === 'string' && hmacKeyOverride.length >= 16) {
        return Buffer.from(hmacKeyOverride, 'utf8');
    }
    return DEFAULT_TICKET_HMAC_BUF;
}
function pruneConsumedTickets(nowMs = Date.now()) {
    for (const [jti, exp] of CONSUMED_TICKET_JTIS) {
        if (exp <= nowMs)
            CONSUMED_TICKET_JTIS.delete(jti);
    }
    while (CONSUMED_TICKET_JTIS.size > MAX_CONSUMED_TICKET_CACHE) {
        const oldest = CONSUMED_TICKET_JTIS.keys().next().value;
        if (oldest === undefined)
            break;
        CONSUMED_TICKET_JTIS.delete(oldest);
    }
}
/**
 * 为指定会话签发一次性（防重放、防篡改、强绑定 sessionKey）扩展异步语音投递票据。
 */
export function createExtensionVoiceDeliveryTicket({ sessionKey, extensionId = 'ext', ttlMs = DEFAULT_TICKET_TTL_MS, nowMs = Date.now(), hmacKey = null, } = {}) {
    const key = String(sessionKey || '').trim();
    if (!key)
        throw new Error('sessionKey is required for voice delivery ticket');
    const safeTtl = Math.max(5_000, Math.min(15 * 60_000, Math.round(Number(ttlMs) || DEFAULT_TICKET_TTL_MS)));
    const payloadObj = {
        v: 1,
        key,
        ext: String(extensionId || 'ext')
            .trim()
            .slice(0, 48),
        jti: crypto.randomBytes(12).toString('hex'),
        exp: nowMs + safeTtl,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sigB64 = crypto
        .createHmac('sha256', getTicketHmacBuffer(hmacKey))
        .update(payloadB64)
        .digest('base64url');
    return {
        ticket: `${payloadB64}.${sigB64}`,
        expiresAt: payloadObj.exp,
        jti: payloadObj.jti,
    };
}
/**
 * 校验并可选核销一次性扩展语音投递票据；若调用方额外传入 requestedKey 且与票据绑定 key 不一致，立即按跨会话伪造拒绝。
 */
export function verifyExtensionVoiceDeliveryTicket(rawTicket, { requestedKey = '', consume = true, nowMs = Date.now(), hmacKey = null, canonicalizeKey = null, } = {}) {
    const token = String(rawTicket || '').trim();
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) {
        return { ok: false, status: 403, code: 'invalid_ticket', error: '扩展语音投递票据格式无效' };
    }
    const payloadB64 = token.slice(0, dotIdx);
    const sigB64 = token.slice(dotIdx + 1);
    const expectedSig = crypto
        .createHmac('sha256', getTicketHmacBuffer(hmacKey))
        .update(payloadB64)
        .digest('base64url');
    const a = Buffer.from(sigB64, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, status: 403, code: 'bad_signature', error: '扩展语音投递票据签名校验失败' };
    }
    let payload;
    try {
        payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    }
    catch {
        return { ok: false, status: 403, code: 'corrupt_ticket', error: '扩展语音投递票据负载损坏' };
    }
    if (!payload || payload.v !== 1 || !payload.key || !payload.jti || !(Number(payload.exp) > nowMs)) {
        return { ok: false, status: 403, code: 'expired_ticket', error: '扩展语音投递票据已过期或缺少字段' };
    }
    const norm = typeof canonicalizeKey === 'function' ? (k) => canonicalizeKey(k) || k : (k) => k;
    const boundKey = norm(String(payload.key).trim());
    const reqKey = String(requestedKey || '').trim();
    if (reqKey && norm(reqKey) !== boundKey) {
        return {
            ok: false,
            status: 403,
            code: 'cross_session_spoof',
            error: `拒绝跨会话投递：票据仅授权 ${boundKey}，请求企图投递至 ${norm(reqKey)}`,
        };
    }
    pruneConsumedTickets(nowMs);
    if (CONSUMED_TICKET_JTIS.has(payload.jti)) {
        return {
            ok: false,
            status: 409,
            code: 'replayed_ticket',
            error: '扩展语音投递票据已被消费，禁止重放',
        };
    }
    if (consume) {
        CONSUMED_TICKET_JTIS.set(payload.jti, Number(payload.exp));
    }
    return {
        ok: true,
        sessionKey: boundKey,
        extensionId: String(payload.ext || 'ext'),
        jti: String(payload.jti),
        expiresAt: Number(payload.exp),
    };
}
/**
 * 校验扩展回传音频 Buffer 的文件头魔数，阻断将任意非音频敏感文件伪装成 base64 语音外带。
 */
export function detectSafeAudioExtension(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12)
        return '';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE')
        return '.wav';
    if (buf.subarray(0, 4).toString('ascii') === 'OggS')
        return '.ogg';
    if (buf.subarray(0, 4).toString('ascii') === 'fLaC')
        return '.flac';
    if (buf.subarray(0, 3).toString('ascii') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0))
        return '.mp3';
    if (buf.subarray(0, 9).toString('ascii') === '#!SILK_V3' ||
        buf.subarray(1, 10).toString('ascii') === '#!SILK_V3')
        return '.silk';
    if (buf.subarray(0, 6).toString('ascii') === '#!AMR\n')
        return '.amr';
    if (buf.subarray(4, 8).toString('ascii') === 'ftyp')
        return '.m4a';
    return '';
}
/**
 * 扩展异步语音受控投递回调处理器 (POST /api/socialV2/ext-deliver-voice)
 * 完整执行回环校验、HMAC 一次性票据核销、会话白名单、静默时段、群权限矩阵与语音预算检查。
 */
export async function handleExtDeliverVoiceRoute(req, ctx, { readBody, sendJson, isLoopback }) {
    if (!checkLoopbackRequest(req, isLoopback)) {
        sendJson({ ok: false, error: '扩展语音投递回调仅限本机回环调用' }, 403);
        return true;
    }
    if (ctx.socialV2?.paused || ctx.cfg?.socialV2?.enabled === false) {
        sendJson({ ok: false, error: 'AI 已暂停或二代模式已关闭，已拒绝异步语音投递' }, 403);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    const voice = ctx.voiceCfg();
    if (!voice.enabled) {
        sendJson({ ok: false, error: '语音功能已关闭' }, 403);
        return true;
    }
    const body = await readBody();
    const rawTicket = String(req.headers?.['x-ext-delivery-ticket'] ?? body?.deliveryTicket ?? '').trim();
    const requestedKey = String(body?.sessionKey ?? body?.key ?? '').trim();
    const ticketRes = verifyExtensionVoiceDeliveryTicket(rawTicket, {
        requestedKey,
        consume: true,
        hmacKey: ctx.extDeliveryHmacKey || null,
        canonicalizeKey: ctx.canonicalV2Key,
    });
    if (!ticketRes.ok) {
        sendJson({ ok: false, error: ticketRes.error, code: ticketRes.code }, ticketRes.status || 403);
        return true;
    }
    const key = ticketRes.sessionKey;
    if (!ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标会话不在当前模式白名单允许范围内' }, 403);
        return true;
    }
    if (ctx.shouldBlockSilentReply(key)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许投递异步语音' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body?.platform ?? body?.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status || 400);
        return true;
    }
    const { kind, id, platform } = target;
    if (platform === 'wechat') {
        sendJson({ ok: false, error: '微信通道暂不支持发送 QQ 语音条' }, 400);
        return true;
    }
    if (typeof ctx.modeAllowed === 'function' &&
        !ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标会话不在当前模式允许范围内' }, 403);
        return true;
    }
    if (kind === 'group' && typeof ctx.botPermissions?.evaluate === 'function') {
        const pPre = ctx.botPermissions.evaluate({
            action: 'sendVoice',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            commit: false,
        });
        if (!pPre.allowed) {
            sendJson({ ok: false, error: pPre.reason || '群权限矩阵禁止发送语音' }, 403);
            return true;
        }
    }
    const audio = decodeVoicePayload(body?.audioBase64, voice, sendJson);
    if (!audio)
        return true;
    const { audioBuf, detectedExt } = audio;
    const tmpFile = path.join(os.tmpdir(), `hakimi-ext-voice-${ticketRes.jti}${detectedExt}`);
    try {
        ctx.voiceBudgetCheck(key, voice);
        if (kind === 'group' && typeof ctx.botPermissions?.evaluate === 'function') {
            const pCommit = ctx.botPermissions.evaluate({
                action: 'sendVoice',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: key,
                commit: true,
            });
            if (!pCommit.allowed) {
                sendJson({ ok: false, error: pCommit.reason || '群权限矩阵禁止发送语音' }, 403);
                return true;
            }
        }
        await fs.promises.writeFile(tmpFile, audioBuf, { mode: 0o600 });
        const sent = await ctx.sendVoiceV2(key, tmpFile, {
            guard: true,
            audit: true,
            skipProcessingWhenUnity: detectedExt === '.wav' || detectedExt === '.silk' || detectedExt === '.mp3',
        });
        const songLabel = String(body?.song || body?.label || ticketRes.extensionId).slice(0, 60);
        ctx.log?.(`[ext-voice] 已通过受控网关投递扩展语音 (${ticketRes.extensionId} -> ${key}): ${songLabel}`);
        ctx.appendActivity?.(`${key} [${ticketRes.extensionId}] 投递异步语音《${songLabel}》`);
        sendJson({
            ok: true,
            key,
            extensionId: ticketRes.extensionId,
            messageId: sent?.messageId ?? null,
            bytes: audioBuf.length,
        });
    }
    catch (error) {
        if (ctx.VoiceRateLimitError && error instanceof ctx.VoiceRateLimitError) {
            sendJson({ ok: false, error: error.message }, 429);
            return true;
        }
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    finally {
        try {
            await fs.promises.unlink(tmpFile);
        }
        catch (cause) {
            fallbackChannel.publish('routes.route-guards:cleanup:handleExtDeliverVoiceRoute.unlink', cause);
        }
    }
    return true;
}
function decodeVoicePayload(value, voice, sendJson) {
    const rawB64 = String(value ?? '')
        .trim()
        .replace(/^base64:\/\//i, '');
    if (!rawB64) {
        sendJson({ ok: false, error: 'audioBase64 不能为空' }, 400);
        return null;
    }
    const maxBytes = Math.min(Math.max(Number(voice.maxBytes) || 12 * 1024 * 1024, 65536), 12 * 1024 * 1024);
    if (rawB64.length > Math.ceil(maxBytes * 1.38)) {
        sendJson({ ok: false, error: `音频负载超过上限 (${Math.round(maxBytes / 1024 / 1024)}MB)` }, 413);
        return null;
    }
    const audioBuf = Buffer.from(rawB64, 'base64');
    if (!audioBuf.length || audioBuf.length > maxBytes) {
        sendJson({ ok: false, error: '音频解码为空或超出字节上限' }, 400);
        return null;
    }
    const detectedExt = detectSafeAudioExtension(audioBuf);
    if (!detectedExt) {
        sendJson({
            ok: false,
            error: '拒绝发送：音频魔数校验失败（仅允许有效 WAV/MP3/OGG/SILK/AMR/FLAC/M4A 音频头）',
        }, 400);
        return null;
    }
    return { audioBuf, detectedExt };
}
