import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { handleExtDeliverVoiceRoute } from './delivery-guards.js';
import { refreshClientLsOnebotMcp } from '../client-ls-runner.js';
import { DOUBAO_TTS_VOICES, EDGE_TTS_VOICES, GOOGLECLOUD_TTS_VOICES, maskTtsConfig, normalizeTtsConfig, synthesizeSpeech, } from '../v5/tts-core.js';
import { describeAudio, inspectAudio, listAudioFiles, parseTargetKey, resolveAudioProcessing, } from '../send-voice-lib.js';
import { normalizeSmartChimeConfig } from '../group-enhancements.js';
import { validateRouteSessionTarget } from '../platform-key.js';
export async function handleSocialVoice(ctx, req, url, { readBody, sendJson }) {
    const input = { ctx, req, url, readBody, sendJson };
    if (req.method === 'POST' && (url.pathname === '/api/voice/send' || url.pathname === '/api/send/voice')) {
        return sendOperatorVoice(input);
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/ext-deliver-voice') {
        return handleExtDeliverVoiceRoute(req, ctx, { readBody, sendJson });
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/send-voice') {
        return sendSessionVoice(input);
    }
    if (url.pathname === '/api/voice/tts/config') {
        return configureTts(input);
    }
    if (req.method === 'POST' && url.pathname === '/api/voice/tts/preview') {
        return previewTts(input);
    }
    if (req.method === 'POST' && url.pathname === '/api/socialV2/speak') {
        return speakText(input);
    }
    if (req.method === 'GET' &&
        (url.pathname === '/api/socialV2/voices' || url.pathname === '/api/voice/list')) {
        return listVoices(input);
    }
    return false;
}
async function sendOperatorVoice({ ctx, req, readBody, sendJson }) {
    const body = await readBody();
    const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
    const isAgentCall = Boolean(agentToken) || req.headers['x-agent-call'] !== undefined;
    const voice = ctx.voiceCfg();
    if (isAgentCall) {
        sendJson({
            ok: false,
            error: 'AI 请改用 /api/socialV2/send-voice（带 key + token），禁止使用操作者语音发送通道',
        }, 403);
        return true;
    }
    const key = String(body.target ?? body.key ?? '').trim();
    const parsedTarget = parseTargetKey(key);
    if (!parsedTarget) {
        sendJson({ ok: false, error: 'target 格式应为 group:群号 或 private:QQ号' }, 400);
        return true;
    }
    if (!ctx.modeAllowed(key, parsedTarget.kind, Number(parsedTarget.id), ctx.cfg, ctx.currentMode)) {
        const a = ctx.cfg.allow ?? {};
        sendJson({
            ok: false,
            error: `目标 ${key} 不在白名单内（config.json allow.groups / allow.private：群 ${(a.groups ?? []).join(', ') || '空'}；私聊 ${(a.private ?? []).join(', ') || '空'}）`,
        }, 403);
        return true;
    }
    let resolved;
    try {
        resolved = ctx.resolveVoicePathForOperator(body.file ?? body.path ?? '');
    }
    catch (errorValue) {
        const error = errorValue;
        sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
        return true;
    }
    try {
        resolveAudioProcessing({
            volume: body.volume ?? voice.defaultVolume,
            normalize: body.normalize === true,
            loudness: body.loudness ?? voice.loudness,
        });
    }
    catch (errorValue) {
        const error = errorValue;
        sendJson({ ok: false, error: error.message }, 400);
        return true;
    }
    const probe = await inspectAudio(resolved.path, {
        maxBytes: voice.maxBytes,
        maxSeconds: voice.maxSeconds,
    });
    if (!probe.ok) {
        sendJson({ ok: false, error: probe.error }, 400);
        return true;
    }
    const preview = {
        key,
        file: resolved.path,
        via: resolved.via,
        bytes: probe.size,
        duration: probe.duration,
        codec: probe.codec,
        detail: describeAudio(probe),
        warnings: probe.warnings ?? [],
        limits: {
            maxSeconds: voice.maxSeconds,
            maxBytes: voice.maxBytes,
            maxPerMinute: voice.maxPerMinute,
            maxPerHour: voice.maxPerHour,
        },
    };
    if (body.dryRun === true) {
        sendJson({ ok: true, dryRun: true, ...preview });
        return true;
    }
    const now = Date.now();
    try {
        ctx.voiceBudgetCheck('operator:cli', voice);
        const sent = await ctx.sendVoiceV2(key, resolved.path, {
            guard: false,
            audit: true,
            audio: {
                volume: body.volume ?? voice.defaultVolume,
                normalize: body.normalize === true,
                loudness: body.loudness ?? voice.loudness,
            },
        });
        ctx.voiceBudgetCommit('operator:cli', now);
        ctx.log(`[voice] (操作者) ${key} 已发送语音 ${path.basename(resolved.path)} (${sent.detail}${sent.audioMode === 'original' ? '' : '，' + sent.audioProcessing}, messageId=${sent.messageId ?? '?'})`);
        ctx.appendActivity(`${key} [voice] (操作者) 发送语音 ${path.basename(resolved.path)} (${sent.detail})`);
        const verification = body.verify === false ? null : await ctx.verifyVoiceMessageSent(sent.messageId);
        let readbackText = null;
        if (body.readback === true && sent.messageId) {
            try {
                const rb = await ctx.bot.call('fetch_ptt_text', { message_id: String(sent.messageId) }, { timeoutMs: 30000 });
                readbackText = rb?.text ?? '';
            }
            catch (errorValue) {
                const error = errorValue;
                ctx.log(`[voice] 转写回读失败：${error?.message ?? error}`);
            }
        }
        sendJson({
            ok: true,
            ...preview,
            messageId: sent.messageId,
            verified: verification?.confirmed === true,
            readback: readbackText,
            audioProcessing: sent.audioProcessing,
            volume: sent.volume,
            loudness: sent.loudness,
        });
    }
    catch (errorValue) {
        const error = errorValue;
        if (error instanceof ctx.VoiceRateLimitError) {
            sendJson({ ok: false, error: error.message }, 429);
            return true;
        }
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
}
async function sendSessionVoice({ ctx, req, readBody, sendJson }) {
    const body = await readBody();
    const token = String(body.token ?? req.headers['x-agent-token'] ?? '').trim();
    const key = String(body.key ?? body.target ?? '').trim();
    const voice = ctx.voiceCfg();
    if (!voice.enabled) {
        sendJson({ ok: false, error: '语音功能已关闭' }, 403);
        return true;
    }
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空（格式 group:群号 或 private:QQ号）' }, 400);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (!token) {
        sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403);
        return true;
    }
    if (!ctx.agentTokenOk(key, token)) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (!ctx.v2ToolEnabled('sendVoice')) {
        sendJson({ ok: false, error: '工具未启用：qq_send_voice' }, 403);
        return true;
    }
    if (!ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (ctx.shouldBlockSilentReply(key)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    const { kind, id, platform } = target;
    if (platform === 'wechat') {
        sendJson({ ok: false, error: '微信通道暂不支持发送 QQ 语音条' }, 400);
        return true;
    }
    if (typeof ctx.modeAllowed === 'function' &&
        !ctx.modeAllowed(key, kind, id, ctx.cfg, ctx.currentMode, platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (kind === 'group' && typeof ctx.botPermissions?.evaluate === 'function') {
        const pVoicePre = ctx.botPermissions.evaluate({
            action: 'sendVoice',
            actorRole: 'autonomous',
            groupId: String(id),
            sessionKey: key,
            commit: false,
        });
        if (!pVoicePre.allowed) {
            sendJson({ ok: false, error: pVoicePre.reason || '权限矩阵禁止发送语音' }, 403);
            return true;
        }
    }
    let resolved;
    try {
        resolved = ctx.resolveVoicePathForV2(body.voice ?? body.file ?? '');
    }
    catch (errorValue) {
        const error = errorValue;
        sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
        return true;
    }
    try {
        ctx.voiceBudgetCheck(key, voice);
        if (body.dryRun === true) {
            const probe = await inspectAudio(resolved.path, {
                maxBytes: voice.maxBytes,
                maxSeconds: voice.maxSeconds,
            });
            if (!probe.ok) {
                sendJson({ ok: false, error: probe.error }, 400);
                return true;
            }
            sendJson({ ok: true, dryRun: true, key, file: resolved.path, detail: describeAudio(probe) });
            return true;
        }
        if (kind === 'group' && typeof ctx.botPermissions?.evaluate === 'function') {
            const pVoiceCommit = ctx.botPermissions.evaluate({
                action: 'sendVoice',
                actorRole: 'autonomous',
                groupId: String(id),
                sessionKey: key,
                commit: true,
            });
            if (!pVoiceCommit.allowed) {
                sendJson({ ok: false, error: pVoiceCommit.reason || '权限矩阵禁止发送语音' }, 403);
                return true;
            }
        }
        const sent = await ctx.sendVoiceForV2(key, body.voice ?? body.file ?? '', {
            label: body.label ? String(body.label).slice(0, 100) : '',
            verify: body.verify ?? null,
            readback: body.readback === true,
            audio: body.volume !== undefined || body.normalize === true || body.loudness !== undefined
                ? {
                    ...(body.volume !== undefined ? { volume: body.volume } : {}),
                    normalize: body.normalize === true,
                    ...(body.loudness !== undefined ? { loudness: body.loudness } : {}),
                }
                : null,
        });
        sendJson({
            ok: true,
            key,
            messageId: sent.messageId,
            file: path.basename(sent.file),
            detail: sent.detail,
            audioProcessing: sent.audioProcessing,
            verified: sent.verification?.confirmed === true,
            readback: sent.readback,
            warnings: sent.warnings,
        });
    }
    catch (errorValue) {
        const error = errorValue;
        if (error instanceof ctx.VoiceRateLimitError) {
            sendJson({ ok: false, error: error.message }, 429);
            return true;
        }
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
}
async function configureTts({ ctx, req, readBody, sendJson }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '该语音合成管理接口仅控制台管理员可用' }, 403);
        return true;
    }
    const normFn = typeof ctx.normalizeTtsConfig === 'function' ? ctx.normalizeTtsConfig : normalizeTtsConfig;
    const maskFn = typeof ctx.maskTtsConfig === 'function' ? ctx.maskTtsConfig : maskTtsConfig;
    if (req.method === 'GET') {
        const cur = normFn(ctx.cfg?.socialV2?.voice?.tts ?? {});
        const allowAiSpeakTool = ctx.cfg?.socialV2?.tools?.sendVoice === true;
        const scCur = normalizeSmartChimeConfig(ctx.cfg?.socialV2?.smartChime ?? {});
        const autoVoice = {
            privateAutoVoiceProb: scCur.privateAutoVoiceProb,
            groupAutoVoiceProb: scCur.groupAutoVoiceProb,
            autoVoiceMaxChars: scCur.autoVoiceMaxChars,
        };
        sendJson({
            ok: true,
            allowAiSpeakTool,
            autoVoice,
            config: { ...maskFn(cur), allowAiSpeakTool },
            voices: ctx.EDGE_TTS_VOICES || EDGE_TTS_VOICES,
            doubaoVoices: ctx.DOUBAO_TTS_VOICES || DOUBAO_TTS_VOICES,
            googlecloudVoices: ctx.GOOGLECLOUD_TTS_VOICES || GOOGLECLOUD_TTS_VOICES,
        });
        return true;
    }
    if (req.method === 'POST') {
        const body = await readBody();
        const incoming = body && typeof body.config === 'object' && body.config ? body.config : body;
        const rawAllowTool = typeof body?.allowAiSpeakTool === 'boolean'
            ? body.allowAiSpeakTool
            : typeof incoming?.allowAiSpeakTool === 'boolean'
                ? incoming.allowAiSpeakTool
                : undefined;
        const rawAutoVoice = body && typeof body.autoVoice === 'object' && body.autoVoice
            ? body.autoVoice
            : incoming && typeof incoming.autoVoice === 'object' && incoming.autoVoice
                ? incoming.autoVoice
                : null;
        const saveVoiceConfig = () => {
            const prev = normFn(ctx.cfg?.socialV2?.voice?.tts ?? {});
            const nextTts = normFn(incoming, prev);
            const prevSendVoiceTool = ctx.cfg?.socialV2?.tools?.sendVoice === true;
            const configFile = path.join(ctx.ROOT, 'config.json');
            const file = ctx.readConfigObject(configFile);
            file.socialV2 = file.socialV2 && typeof file.socialV2 === 'object' ? file.socialV2 : {};
            file.socialV2.voice =
                file.socialV2.voice && typeof file.socialV2.voice === 'object' ? file.socialV2.voice : {};
            if (nextTts.enabled === true)
                file.socialV2.voice.enabled = true;
            file.socialV2.voice.tts = nextTts;
            if (typeof rawAllowTool === 'boolean') {
                file.socialV2.tools =
                    file.socialV2.tools && typeof file.socialV2.tools === 'object' ? file.socialV2.tools : {};
                file.socialV2.tools.sendVoice = rawAllowTool;
            }
            if (rawAutoVoice) {
                file.socialV2.smartChime = normalizeSmartChimeConfig(rawAutoVoice, file.socialV2.smartChime ?? ctx.cfg?.socialV2?.smartChime ?? {});
            }
            ctx.atomicWriteJson(configFile, file);
            ctx.cfg.socialV2 = ctx.cfg.socialV2 && typeof ctx.cfg.socialV2 === 'object' ? ctx.cfg.socialV2 : {};
            ctx.cfg.socialV2.voice =
                ctx.cfg.socialV2.voice && typeof ctx.cfg.socialV2.voice === 'object' ? ctx.cfg.socialV2.voice : {};
            if (nextTts.enabled === true)
                ctx.cfg.socialV2.voice.enabled = true;
            ctx.cfg.socialV2.voice.tts = nextTts;
            if (typeof rawAllowTool === 'boolean') {
                ctx.cfg.socialV2.tools =
                    ctx.cfg.socialV2.tools && typeof ctx.cfg.socialV2.tools === 'object' ? ctx.cfg.socialV2.tools : {};
                ctx.cfg.socialV2.tools.sendVoice = rawAllowTool;
            }
            if (rawAutoVoice) {
                ctx.cfg.socialV2.smartChime = file.socialV2.smartChime;
            }
            const scNext = normalizeSmartChimeConfig(ctx.cfg?.socialV2?.smartChime ?? {});
            const autoVoice = {
                privateAutoVoiceProb: scNext.privateAutoVoiceProb,
                groupAutoVoiceProb: scNext.groupAutoVoiceProb,
                autoVoiceMaxChars: scNext.autoVoiceMaxChars,
            };
            const nextSendVoiceTool = ctx.cfg?.socialV2?.tools?.sendVoice === true;
            if (prevSendVoiceTool !== nextSendVoiceTool) {
                void refreshClientLsOnebotMcp({
                    fetchImpl: ctx.fetchImpl || fetch,
                    log: ctx.log || (() => { }),
                }).catch((cause) => fallbackChannel.publish('v5.social-voice:fallback:configureTts.refreshClientLsOnebotMcp', cause));
            }
            ctx.log?.(`控制台：已保存 TTS 语音配置 (enabled=${nextTts.enabled}, allowSpeakTool=${nextSendVoiceTool}, spontaneous=${nextTts.spontaneousSpeak}, privAuto=${autoVoice.privateAutoVoiceProb}, groupAuto=${autoVoice.groupAutoVoiceProb}, engine=${nextTts.engine})`);
            sendJson({
                ok: true,
                allowAiSpeakTool: nextSendVoiceTool,
                autoVoice,
                config: { ...maskFn(nextTts), allowAiSpeakTool: nextSendVoiceTool },
                voices: ctx.EDGE_TTS_VOICES || EDGE_TTS_VOICES,
                doubaoVoices: ctx.DOUBAO_TTS_VOICES || DOUBAO_TTS_VOICES,
                googlecloudVoices: ctx.GOOGLECLOUD_TTS_VOICES || GOOGLECLOUD_TTS_VOICES,
            });
            return true;
        };
        return saveVoiceConfig();
    }
    return false;
}
async function previewTts({ ctx, req, readBody, sendJson }) {
    if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
        sendJson({ ok: false, error: '试听接口仅控制台管理员可用' }, 403);
        return true;
    }
    const body = await readBody();
    const normFn = typeof ctx.normalizeTtsConfig === 'function' ? ctx.normalizeTtsConfig : normalizeTtsConfig;
    const synthFn = typeof ctx.synthesizeSpeech === 'function' ? ctx.synthesizeSpeech : synthesizeSpeech;
    const prev = normFn(ctx.cfg?.socialV2?.voice?.tts ?? {});
    const draft = body && typeof body.config === 'object' && body.config ? body.config : {};
    const merged = normFn({ ...draft, enabled: true }, prev);
    const previewText = String(body?.text || '主人好呀，这是一条测试语音，听起来自然吗？').trim();
    const previewRoleName = String(body?.roleName || '')
        .trim()
        .slice(0, 64);
    try {
        const cacheDir = path.join(ctx.STATE_DIR, 'voice-cache');
        const res = await synthFn({
            text: previewText,
            config: merged,
            roleName: previewRoleName,
            cacheDir,
            log: ctx.log,
        });
        const buf = await fs.promises.readFile(res.filePath);
        try {
            await fs.promises.unlink(res.filePath);
        }
        catch (cause) {
            fallbackChannel.publish('v5.social-voice:cleanup:handleSocialVoice.unlink', cause);
        }
        sendJson({
            ok: true,
            mimeType: res.mimeType,
            audioBase64: buf.toString('base64'),
            bytes: res.bytes,
            engineUsed: res.engineUsed,
            roleName: res.roleName || '',
            hasRoleBinding: Boolean(res.hasRoleBinding),
            cleanText: res.cleanText,
        });
    }
    catch (errorValue) {
        const error = errorValue;
        sendJson({ ok: false, error: `语音试听失败：${error?.message ?? error}` }, 400);
    }
    return true;
}
async function speakText({ ctx, req, readBody, sendJson }) {
    const body = await readBody();
    const token = String(body.token ?? req.headers['x-agent-token'] ?? '').trim();
    const key = String(body.key ?? body.target ?? '').trim();
    const text = String(body.text ?? '').trim();
    const instructions = typeof body.instructions === 'string' ? body.instructions.trim().slice(0, 300) : '';
    const throughSeq = body.throughSeq ?? null;
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空（格式 group:群号 或 private:QQ号）' }, 400);
        return true;
    }
    if (!text) {
        sendJson({ ok: false, error: '语音内容 text 不能为空' }, 400);
        return true;
    }
    if (ctx.currentMode !== 'reserved2') {
        sendJson({ ok: false, error: '该接口仅 reserved2 模式可用' }, 403);
        return true;
    }
    if (!token) {
        sendJson({ ok: false, error: 'reserved2 模式发送语音必须携带 agent token' }, 403);
        return true;
    }
    if (!ctx.agentTokenOk(key, token)) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (!ctx.v2ToolEnabled('sendVoice')) {
        sendJson({ ok: false, error: '工具未启用：qq_speak' }, 403);
        return true;
    }
    if (!ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (ctx.shouldBlockSilentReply(key)) {
        sendJson({ ok: false, error: '静默模式已开启，当前不允许发送' }, 403);
        return true;
    }
    const target = validateRouteSessionTarget(key, body.platform ?? body.channel, ctx);
    if (!target.ok) {
        sendJson({ ok: false, error: target.error }, target.status);
        return true;
    }
    if (target.platform === 'wechat') {
        sendJson({ ok: false, error: '微信通道暂不支持发送 QQ 语音条' }, 400);
        return true;
    }
    if (typeof ctx.modeAllowed === 'function' &&
        !ctx.modeAllowed(key, target.kind, target.id, ctx.cfg, ctx.currentMode, target.platform)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    const needGroupVoicePerm = target.kind === 'group' && typeof ctx.botPermissions?.evaluate === 'function';
    if (needGroupVoicePerm) {
        const pVoicePre = ctx.botPermissions.evaluate({
            action: 'sendVoice',
            actorRole: 'autonomous',
            groupId: String(target.id),
            sessionKey: key,
            commit: false,
        });
        if (!pVoicePre.allowed) {
            sendJson({ ok: false, error: pVoicePre.reason || '权限矩阵禁止发送语音' }, 403);
            return true;
        }
    }
    let voicePermCommitted = false;
    const commitGroupVoicePerm = () => {
        if (!needGroupVoicePerm || voicePermCommitted)
            return;
        const pVoiceCommit = ctx.botPermissions.evaluate({
            action: 'sendVoice',
            actorRole: 'autonomous',
            groupId: String(target.id),
            sessionKey: key,
            commit: true,
        });
        if (!pVoiceCommit.allowed) {
            const permErr = new Error(pVoiceCommit.reason || '权限矩阵禁止发送语音');
            permErr.httpStatus = 403;
            permErr.code = 'PERMISSION_DENIED';
            throw permErr;
        }
        voicePermCommitted = true;
    };
    try {
        const res = await ctx.speakVoiceV2(key, text, {
            throughSeq,
            instructions,
            onBeforeSend: commitGroupVoicePerm,
        });
        if (needGroupVoicePerm &&
            !voicePermCommitted &&
            res?.ok &&
            !('deduplicated' in res && res.deduplicated)) {
            commitGroupVoicePerm();
        }
        sendJson(res);
    }
    catch (errorValue) {
        const error = errorValue;
        if (error?.httpStatus === 403) {
            sendJson({ ok: false, error: error.message }, 403);
            return true;
        }
        if (error instanceof ctx.VoiceRateLimitError) {
            sendJson({ ok: false, error: error.message }, 429);
            return true;
        }
        sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
    }
    return true;
}
async function listVoices({ ctx, req, url, sendJson }) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const voice = ctx.voiceCfg();
    const agentCall = Boolean(req.headers['x-agent-token']);
    if (agentCall && !voice.enabled) {
        sendJson({ ok: false, error: '语音功能已关闭' }, 403);
        return true;
    }
    if (agentCall && !key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (agentCall && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (agentCall && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (agentCall && !ctx.v2ToolEnabled('sendVoice')) {
        sendJson({ ok: false, error: '工具未启用：qq_send_voice' }, 403);
        return true;
    }
    const wantProbe = url.searchParams.get('probe') !== '0';
    try {
        const targetFiles = listAudioFiles(voice.dir).slice(0, 100);
        const items = new Array(targetFiles.length);
        let probeCursor = 0;
        const workerCount = Math.min(wantProbe ? 6 : 1, Math.max(1, targetFiles.length));
        await Promise.all(Array.from({ length: workerCount }, async () => {
            while (probeCursor < targetFiles.length) {
                const idx = probeCursor++;
                const f = targetFiles[idx];
                const entry = { name: path.relative(voice.dir, f).split(path.sep).join('/') };
                if (wantProbe) {
                    const info = await inspectAudio(f, {
                        maxBytes: voice.maxBytes,
                        maxSeconds: voice.maxSeconds,
                    });
                    entry.ok = info.ok;
                    entry.bytes = info.size;
                    entry.detail = info.ok ? describeAudio(info) : null;
                    entry.seconds = info.duration ?? null;
                    if (!info.ok)
                        entry.error = info.error;
                }
                items[idx] = entry;
            }
        }));
        sendJson({
            ok: true,
            key: key || null,
            dir: agentCall ? undefined : voice.dir,
            count: items.length,
            voices: items,
            limits: {
                maxSeconds: voice.maxSeconds,
                maxBytes: voice.maxBytes,
                maxPerMinute: voice.maxPerMinute,
                maxPerHour: voice.maxPerHour,
            },
            hint: items.length
                ? '用 qq_send_voice 传 name 即可把其中一个当语音发出去'
                : agentCall
                    ? '语音库为空：请让管理员先把音频放进语音库'
                    : `语音库为空：把音频文件放进 ${voice.dir} 后重试`,
        });
    }
    catch (errorValue) {
        const error = errorValue;
        sendJson({ ok: false, error: `读取语音库失败：${error?.message ?? error}` }, 500);
    }
    return true;
}
