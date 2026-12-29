import { fallbackChannel } from '../runtime-error-telemetry.js';
import { createChatBots, watchBotTurn } from '../chat-bots.js';
import { botHistoryStore } from '../bot-history.js';
import { botStickerShelf } from '../bot-stickers.js';
import { callSenseVoiceAsr } from '../group-enhancements.js';
import { synthesizeSpeech } from '../v5/tts-core.js';
import fs from 'node:fs';
import path from 'node:path';
import { createGenericChannelAdapter, normalizeGenericChannelConfig } from '../generic-adapter.js';
import { createCompanionStateManager } from '../companion-state.js';
import { mdToPlain, splitForQQ } from '../md-to-plain.js';
import { sanitizeUntrustedText } from '../qq-model-view.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { getOrCreateBuiltinHakimiHeart } from '../memory/hakimi-heart-core.js';
import { messageOf, } from './v5-companion-contracts.js';
function prepareOwnerHeart(ports, getCompanion, owner, payload, cfg) {
    const { sqliteMemory, convKey, STATE_DIR, log, extensionManager } = ports;
    if (owner && payload.owner && cfg.socialV2?.memoryV2?.enabled !== false && sqliteMemory?.growth) {
        const scope = convKey('private', payload.owner, 'qq');
        const now = Date.now();
        const growth = sqliteMemory.growth;
        const text = payload.proactive ? '' : payload.row?.text || '';
        if (text)
            growth.observe(scope, payload.owner, text, now);
        const profile = growth.snapshot(scope, now, text ? now : 0);
        const snap = getCompanion().getSnapshot();
        const mood = snap?.config?.moodEnabled === false ? null : snap?.mood;
        const sleeping = snap?.circadian?.phase === 'sleeping';
        const builtIn = getOrCreateBuiltinHakimiHeart({ stateDir: STATE_DIR, log });
        const snapPayload = profile?.enabled && profile.linked
            ? {
                ...profile,
                sleeping,
                samples: mood ? profile.samples : [],
                mood: mood ? { name: mood.label, v: mood.valence, energy: mood.arousal } : null,
            }
            : null;
        const bhRes = builtIn.onBeforeWake({
            modelFacing: true,
            sessionKey: scope,
            isOwnerSession: true,
            reason: payload.proactive ? 'proactive' : 'private',
            unreadCount: text ? 1 : 0,
            recentUserText: text,
            heartSnapshot: snapPayload,
        });
        if (bhRes?.active) {
            return String(bhRes.extraPrompt || '').slice(0, 1200);
        }
        else if (profile?.enabled && profile.linked) {
            if (payload.proactive && (sleeping || profile.quiet))
                return { silent: true };
            return extensionManager.runHook('onBeforeWake', {
                sessionKey: scope,
                isOwnerSession: true,
                reason: payload.proactive ? 'proactive' : 'private',
                unreadCount: text ? 1 : 0,
                recentUserText: text,
                channelMessage: payload.channelMessage ?? null,
            }, { heartOnly: true, heartSnapshot: snapPayload });
        }
    }
    return '';
}
function buildChannelPrompt(ports, owner, payload, gCfg, roleHint, heartHint) {
    const { sharedMemory } = ports;
    const sharedMemBlock = owner || gCfg.injectSharedMemoryPublic !== false
        ? sharedMemory.buildPromptInjection({
            isOwnerSession: owner,
            isGroupSession: !owner,
            contextQuery: payload.text,
        })
        : '';
    const safeSender = sanitizeUntrustedText(payload.senderName || '外部用户');
    const safeText = sanitizeUntrustedText(payload.text);
    const promptBody = [
        `【外部通用桥接通道消息】频道=${payload.channelId}${payload.threadId ? ` 话题=${payload.threadId}` : ''} (${payload.isGroup ? '群聊/公共场景' : '私聊场景'})`,
        payload.proactive
            ? '现在没有新消息。仅在有自然的未完话题时主动说一句，否则输出 [SILENT]。不要追问或催促。'
            : `${safeSender}：${safeText}`,
        '请直接输出你想回复的纯文本内容（自然简短，禁止使用 Markdown 代码块或列表格式，不要调用任何 QQ 发送工具；如果认为不需要回复请只输出 [SILENT]）。',
    ].join('\n');
    const fullPrompt = [
        roleHint ? `【当前角色设定】\n${roleHint}` : '',
        sharedMemBlock ? sharedMemBlock.trim() : '',
        heartHint,
        promptBody,
    ]
        .filter(Boolean)
        .join('\n\n');
    return { fullPrompt, safeSender, safeText };
}
function formatChannelReply(ports, rawReply, payload, gCfg, sessionId, safeSender) {
    const { isSilentMarker, hasKnownTokenFragment, log, redactKnownTokensOnly, appendActivity } = ports;
    const plain = mdToPlain(String(rawReply || '')).trim();
    if (payload.loadImage && /agy-bot-[\w-]+[\\/]|img_[a-f0-9]{32}\.(?:png|jpe?g|webp)/i.test(plain))
        return { ok: true, silent: true };
    if (!plain || isSilentMarker(plain)) {
        return { ok: true, replyText: '', segments: [], silent: true };
    }
    const hasGenericTokLeak = Boolean(gCfg.token && gCfg.token.length >= 12 && plain.includes(gCfg.token.slice(0, 12)));
    if (SENSITIVE_RE.test(plain) || hasKnownTokenFragment(plain) || hasGenericTokLeak) {
        log(`[generic-channel] ⚠️ 外部通道 (${sessionId}) 回复命中敏感信息安全拦截`);
        return { ok: false, status: 403, error: '回复因包含疑似敏感信息已被安全策略拦截' };
    }
    const segments = splitForQQ(redactKnownTokensOnly(plain));
    appendActivity(`通用接口 [${payload.channelId}] ${safeSender} → 回复 ${plain.slice(0, 50)}`);
    return { ok: true, replyText: plain, segments, silent: false };
}
async function channelContent(payload, fullPrompt, safeText) {
    const first = { type: 'text', text: fullPrompt };
    const content = [first];
    if (payload.loadImage) {
        try {
            const images = await payload.loadImage();
            content.push(...(Array.isArray(images) ? images.slice(0, 4) : [images]));
        }
        catch {
            if (payload.row)
                payload.row.text = payload.row.text.replace('[图片]', '[图片加载失败]');
            if (!safeText.replaceAll('[图片]', '').trim())
                return;
            first.text += '\n图片不可用，仅回复文字，不猜测图片内容。';
        }
    }
    return content;
}
function createChannelHandler(ports, getCompanion) {
    const { getCfg, getApi, getIsAgyBackend, getDshReady, genericChannelLocks, learnerSessions, ensureChatModel, genericWakeCounter, currentRoleHintV2, learnerCollectors, waitLearnerTurn, } = ports;
    async function handleGenericChannelMessage(payload, gCfg) {
        if (!getDshReady()) {
            return { ok: false, status: 503, error: 'AI 推理引擎尚未就绪，请先确认 Antigravity 客户端已打开' };
        }
        const cfg = getCfg();
        const api = getApi();
        const isAgyBackend = getIsAgyBackend();
        const sessionId = payload.sessionKey;
        const prevChain = genericChannelLocks.get(sessionId) || Promise.resolve();
        const { resolve: releaseLock, promise: nextChain } = Promise.withResolvers();
        const chainEntry = prevChain.then(() => nextChain);
        genericChannelLocks.set(sessionId, chainEntry);
        await prevChain;
        let unsubscribe;
        let liveTurn = '';
        try {
            learnerSessions.add(sessionId);
            await api.sessions.create({ sessionId, agentPreset: cfg.slang?.learnerPreset || 'qq-chat' });
            api.events.follow?.(sessionId);
            await ensureChatModel(sessionId);
            const rot = isAgyBackend && typeof api.checkAndRotateIfNeeded === 'function'
                ? api.checkAndRotateIfNeeded(sessionId)
                : { rotated: false };
            const ctxStatsNow = isAgyBackend && typeof api.getSessionContextStats === 'function'
                ? api.getSessionContextStats(sessionId)
                : null;
            const isFreshConv = Boolean(ctxStatsNow && !ctxStatsNow.conversationId);
            const count = (genericWakeCounter.get(sessionId) || 0) + 1;
            genericWakeCounter.set(sessionId, count);
            const injectEvery = Math.max(1, Number(cfg.role?.injectEveryNWakes ?? 12) || 12);
            const needRole = isFreshConv || rot.rotated || count === 1 || (count - 1) % injectEvery === 0;
            const roleHint = needRole ? currentRoleHintV2() : '';
            const owner = !!payload.owner && !payload.isGroup && payload.owner === String(cfg.ownerQQ);
            if (payload.owner && !owner)
                return { ok: false };
            const heart = prepareOwnerHeart(ports, getCompanion, owner, payload, cfg);
            let heartHint = '';
            if (typeof heart === 'string')
                heartHint = heart;
            else if ('silent' in heart)
                return { ok: true, silent: true };
            else {
                const hook = await heart;
                if (hook?.skip)
                    return { ok: true, silent: true };
                heartHint = (hook?.extraPrompts || [])
                    .filter((p) => p.extensionId === 'hakimi-heart')
                    .map((p) => p.text)
                    .join('\n')
                    .slice(0, 1200);
            }
            const { fullPrompt, safeSender, safeText } = buildChannelPrompt(ports, owner, payload, gCfg, roleHint, heartHint);
            const timeoutMs = payload.timeoutMs || gCfg.replyTimeoutMs || 120000;
            const content = await channelContent(payload, fullPrompt, safeText);
            if (!content)
                return { ok: true, silent: true };
            learnerCollectors.delete(sessionId);
            const waitP = waitLearnerTurn(sessionId, timeoutMs);
            let needStopTurn = true;
            let accepted;
            try {
                if (payload.row)
                    unsubscribe = watchBotTurn(api, sessionId, payload.row, id => { liveTurn = id; });
                accepted = await api.sessions.prompt({
                    sessionId,
                    mode: 'queue',
                    content,
                    promptPreview: `[外部通道] ${safeSender}：${safeText}`,
                });
            }
            catch (promptErr) {
                waitP.cancel?.('prompt failed');
                void waitP.catch(() => fallbackChannel.publish('bridge.companion-and-slow-runtime:cancel:waitLearnerTurn'));
                throw promptErr;
            }
            if (!accepted?.result?.ok) {
                waitP.cancel?.('prompt rejected');
                void waitP.catch(() => fallbackChannel.publish('bridge.companion-and-slow-runtime:cancel:waitLearnerTurn'));
                needStopTurn = false;
                return { ok: false, status: 500, error: accepted?.result?.error?.message || '提交外部消息失败' };
            }
            let rawReply;
            try {
                rawReply = await waitP;
                needStopTurn = false;
            }
            catch (waitErr) {
                waitP.cancel?.('wait aborted');
                if (needStopTurn) {
                    try {
                        await api.stopSessionWork?.(sessionId);
                    }
                    catch (cause) {
                        fallbackChannel.publish('bridge.companion-and-slow-runtime:cleanup:handleGenericChannelMessage.stopSessionWork', cause);
                    }
                }
                throw waitErr;
            }
            const reply = formatChannelReply(ports, rawReply, payload, gCfg, sessionId, safeSender);
            if (!liveTurn || !reply.ok || !reply.replyText)
                return reply;
            // Only a successful transport send is a delivery receipt, including partial sends.
            return { ...reply, delivered(text) {
                    try {
                        const entries = splitForQQ(ports.redactKnownTokensOnly(text));
                        if (entries.length)
                            api.emitLive?.({ type: 'fast_reply', sessionId, key: sessionId,
                                turnId: liveTurn, text: entries[0], entries, streamed: false });
                    }
                    catch (cause) {
                        fallbackChannel.publish('generic-channel:receipt', cause);
                    }
                } };
        }
        catch (err) {
            return { ok: false, status: 500, error: messageOf(err) };
        }
        finally {
            unsubscribe?.();
            releaseLock();
            if (genericChannelLocks.get(sessionId) === chainEntry) {
                genericChannelLocks.delete(sessionId);
            }
        }
    }
    return handleGenericChannelMessage;
}
export function createChannelRuntime(ports, cfgInit, getCompanion) {
    const { getCfg, log, STATE_DIR, atomicWriteJson, readRoleState, getSemanticAux, hasKnownTokenFragment, redactKnownTokensOnly, } = ports;
    cfgInit.genericChannel = normalizeGenericChannelConfig(cfgInit.genericChannel);
    const handleGenericChannelMessage = createChannelHandler(ports, getCompanion);
    const genericAdapter = createGenericChannelAdapter({
        getConfig: () => getCfg().genericChannel,
        onMessage: handleGenericChannelMessage,
        log,
    });
    const botQuotaFile = path.join(STATE_DIR, 'chat-bot-quota.json');
    genericAdapter.bots = createChatBots({
        currentOwner: () => getCfg().ownerQQ,
        archive: botHistoryStore(STATE_DIR, atomicWriteJson),
        stickers: botStickerShelf(STATE_DIR, atomicWriteJson),
        transcribe: async (audioBuffer) => (await callSenseVoiceAsr({
            audioBuffer,
            fileName: 'voice.ogg',
            mimeType: 'audio/ogg',
            config: getCfg().socialV2?.smartChime ?? {},
        })).text,
        synthesize: async (text, signal) => {
            const config = getCfg().socialV2?.voice?.tts;
            if (!config?.enabled)
                return;
            const speech = await synthesizeSpeech({
                text,
                config,
                signal,
                roleName: readRoleState()?.role ?? '',
                cacheDir: path.join(STATE_DIR, 'voice-cache'),
            });
            try {
                if (speech.bytes > 8388608 || speech.displayText.trim() !== text.trim())
                    return;
                const ext = path.extname(speech.fileName);
                return {
                    buffer: await fs.promises.readFile(speech.filePath),
                    name: 'voice' + ext,
                    method: /^\.(ogg|mp3|m4a)$/i.test(ext) ? 'sendVoice' : 'sendDocument',
                };
            }
            finally {
                await fs.promises
                    .unlink(speech.filePath)
                    .catch((cause) => fallbackChannel.publish('bridge.companion-and-slow-runtime:cleanup:speechFile', cause));
            }
        },
        loadQuota: () => (fs.existsSync(botQuotaFile) ? JSON.parse(fs.readFileSync(botQuotaFile, 'utf8')) : {}),
        saveQuota: (quota) => atomicWriteJson(botQuotaFile, quota),
        reply: handleGenericChannelMessage,
        predict: async (args) => getCfg().semanticAux?.enabled ? (getSemanticAux()?.judgeSilenceWithLlm(args) ?? null) : null,
        redact: (text) => SENSITIVE_RE.test(text) || hasKnownTokenFragment(text)
            ? '[敏感内容已隐藏]'
            : redactKnownTokensOnly(text),
    });
    return { handleGenericChannelMessage, genericAdapter };
}
