import { usesBackgroundDrawing } from './ref-image-settings.js';
import { managedStudio } from './studio-fallback.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { resolveCodexBinary } from '../codex-imagegen.js';
import { buildSlangContext } from '../slang-learner.js';
import { buildStickerContext, buildStickerStrategyHint, evaluateStickerTurnGate, filterStickerEntries, } from '../sticker-lib.js';
import { evaluateKaomojiTurnGate, buildKaomojiPromptLine } from '../kaomoji-lib.js';
import { buildProviderMemoryBlock, buildProviderPersonaBlock } from '../owner-context.js';
export async function handleSocialPrompt(ctx, req, url, { sendJson }, identityForSession) {
    if (req.method === 'GET' && url.pathname === '/api/socialV2/prompt') {
        const detail = resolvePrompt(ctx, req, url, sendJson, identityForSession);
        if (!detail)
            return true;
        return sendFullPrompt(ctx, sendJson, detail);
    }
    return false;
}
function resolvePrompt(ctx, req, url, sendJson, identityForSession) {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const rawSection = String(url.searchParams.get('section') ?? 'all')
        .trim()
        .toLowerCase();
    const section = ['all', 'role', 'config', 'memory'].includes(rawSection) ? rawSection : 'all';
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return null;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return null;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return null;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('getPrompt')) {
        sendJson({ ok: false, error: '工具未启用：qq_get_prompt' }, 403);
        return null;
    }
    const st = ctx.getSocialV2State(key);
    const roleState = ctx.readRoleState();
    const providerActive = Boolean(ctx.ownerContext?.isTargetKey?.(key));
    const providerCtx = providerActive ? ctx.ownerContext.getLatestContext(key) : null;
    const effectiveRole = providerActive
        ? providerCtx?.name || 'Provider'
        : typeof ctx.resolveSessionRole === 'function'
            ? ctx.resolveSessionRole(key)
            : (roleState.role ?? null);
    const effectiveRoleHint = providerActive
        ? providerCtx
            ? buildProviderPersonaBlock(providerCtx)
            : ''
        : ctx.currentMode === 'reserved2'
            ? ctx.currentRoleHintV2(key)
            : ctx.currentRoleHint(key);
    const selfInfo = {
        nickname: ctx.selfDisplayName || null,
        userId: ctx.selfUserId || null,
        line: identityForSession(key).trim() || null,
    };
    if (section === 'role') {
        sendJson({
            ok: true,
            key,
            section: 'role',
            time: new Date().toISOString(),
            self: selfInfo,
            role: {
                name: effectiveRole,
                hint: effectiveRoleHint,
            },
        });
        return null;
    }
    const effectiveMemory = providerActive
        ? providerCtx
            ? buildProviderMemoryBlock(providerCtx)
            : ''
        : ctx.formatMemoryV2(st);
    const scopedStForPart = providerActive && providerCtx
        ? {
            ...st,
            recentMessages: ctx.ownerContext.filterMessagesForScope(key, st.recentMessages, providerCtx.scopeId),
        }
        : st;
    const effectiveParticipation = ctx.formatParticipationV2(scopedStForPart, key);
    if (section === 'memory') {
        sendJson({
            ok: true,
            key,
            section: 'memory',
            time: new Date().toISOString(),
            memory: effectiveMemory,
            participation: effectiveParticipation,
        });
        return null;
    }
    const enabledTools = listPromptTools(ctx, key);
    if (section === 'config') {
        sendJson({
            ok: true,
            key,
            section: 'config',
            time: new Date().toISOString(),
            self: selfInfo,
            roleName: effectiveRole,
            recommended: ctx.cfg.socialV2?.provideRecommendations === false
                ? null
                : {
                    wake: ctx.cfg.socialV2?.wake ?? {},
                    send: ctx.cfg.socialV2?.send ?? {},
                    wait: ctx.cfg.socialV2?.wait ?? {},
                    proactive: ctx.cfg.socialV2?.proactive ?? {},
                },
            enabledTools,
            replyTiming: ctx.replyTimingV2(st),
            unreadCount: st.unread.length,
            recentCount: st.recentMessages.length,
            currentWakeConfig: st.wakeConfig,
            wakeSafety: ctx.computeWakeSafetyV2(st.wakeConfig),
        });
        return null;
    }
    return {
        st,
        key,
        selfInfo,
        effectiveRole,
        effectiveRoleHint,
        enabledTools,
        scopedStForPart,
        effectiveMemory,
        effectiveParticipation,
    };
}
function listPromptTools(ctx, key) {
    const toolMap = {
        getPrompt: 'qq_get_prompt',
        getUnread: 'qq_get_unread_messages',
        getRecent: 'qq_get_recent_messages',
        socialState: 'qq_social_state',
        sendGroup: 'qq_send_group_message',
        sendPrivate: 'qq_send_private_message',
        reply: 'qq_reply',
        sendBurst: 'qq_send_burst',
        sendMessage: 'qq_send_message',
        waitMessages: 'qq_wait_for_messages',
        feedback: 'qq_report_feedback',
        getMyRecent: 'qq_get_my_recent_messages',
        getMessageDetail: 'qq_get_message_detail',
        getActiveMembers: 'qq_get_active_members',
        setWakeConfig: 'qq_set_wake_config',
        markRead: 'qq_mark_read',
        memory: 'qq_memory_append / qq_memory_query / qq_memory_remove / qq_memory_clear',
        slangQuery: 'qq_slang_query',
        slangSubmit: 'qq_slang_submit',
        getImages: 'qq_get_message_images',
        getForwardMsg: 'qq_get_forward_msg',
        sendPoke: 'qq_send_poke',
        reactEmoji: 'qq_react_emoji',
        recallMessage: 'qq_recall_message',
        listStickers: 'qq_list_stickers',
        getStickerImage: 'qq_get_sticker_image',
        sendSticker: 'qq_send_sticker',
        setStickerRemark: 'qq_set_sticker_remark',
        stickerNote: 'qq_sticker_note',
        collectSticker: 'qq_collect_sticker',
        getSelfImage: 'qq_get_self_image',
        sendSelfImage: 'qq_send_self_image',
        sendGeneratedImage: 'qq_send_generated_image',
        sendWebImage: 'qq_send_web_image',
        sendExtractedVideo: 'qq_extract_and_send_video',
        ...(() => {
            const stCfg = ctx.refImageStore?.getStudioConfig?.({ maskSecret: false });
            const hasExtImg = usesBackgroundDrawing(stCfg, key, ctx) || managedStudio(stCfg) ||
                (stCfg?.provider === 'openai-compat' && Boolean(stCfg.apiKey)) ||
                (stCfg?.provider === 'comfyui' && Boolean(stCfg.comfyuiBaseUrl));
            return hasExtImg || resolveCodexBinary() ? { codexGenerateImage: 'qq_codex_generate_image' } : {};
        })(),
        sendVoice: 'qq_speak / qq_send_voice / qq_list_voices',
        reminders: 'qq_reminder_add / qq_reminder_list / qq_reminder_remove',
        music: 'music_listen / music_search / qq_share_music',
    };
    const tools = ctx.cfg.socialV2?.tools ?? {};
    const stickerToolFlags = new Set([
        'listStickers',
        'getStickerImage',
        'sendSticker',
        'setStickerRemark',
        'stickerNote',
        'collectSticker',
    ]);
    const enabledTools = [];
    for (const [flag, name] of Object.entries(toolMap)) {
        if (tools[flag] !== false && !(stickerToolFlags.has(flag) && !ctx.stickerEnabled()))
            enabledTools.push(name);
    }
    return enabledTools;
}
async function sendFullPrompt(ctx, sendJson, { st, key, selfInfo, effectiveRole, effectiveRoleHint, enabledTools, scopedStForPart, effectiveMemory, effectiveParticipation, }) {
    // 让 prompt 里的表情摘要尽量新鲜：按 TTL 同步一次 QQ 收藏表情（失败不阻塞）。
    if (ctx.cfg.socialV2?.sticker?.enabled !== false) {
        try {
            await ctx.syncStickerLibrary(false);
        }
        catch (cause) {
            fallbackChannel.publish('v5.social-prompt:fallback:handleSocialPrompt.syncStickerLibrary', cause);
        }
    }
    const promptContextQuery = typeof ctx.extractContextQueryV2 === 'function'
        ? ctx.extractContextQueryV2(st)
        : [
            ...(Array.isArray(st?.unread) ? st.unread : []),
            ...(Array.isArray(st?.recentMessages) ? st.recentMessages.slice(-6) : []),
        ]
            .filter((m) => m && !m.isSelf)
            .map((m) => String(m.plain || m.text || '').trim())
            .filter(Boolean)
            .join(' ');
    const slangList = (ctx.confirmedSlangListV2(key, { contextQuery: promptContextQuery }) || [])
        .slice(0, 15)
        .map((e) => ({ content: e?.content || '', meaning: e?.meaning || '', usage: e?.usage || '' }));
    sendJson({
        ok: true,
        key,
        section: 'all',
        time: new Date().toISOString(),
        // 机器人自己的身份：agent 需要它才能把「@樰」对到自己身上（issue #29）。
        self: selfInfo,
        role: { name: effectiveRole, hint: effectiveRoleHint },
        recommended: ctx.cfg.socialV2?.provideRecommendations === false
            ? null
            : {
                wake: ctx.cfg.socialV2?.wake ?? {},
                send: ctx.cfg.socialV2?.send ?? {},
                wait: ctx.cfg.socialV2?.wait ?? {},
                proactive: ctx.cfg.socialV2?.proactive ?? {},
            },
        enabledTools,
        replyTiming: ctx.replyTimingV2(st),
        unreadCount: st.unread.length,
        recentCount: scopedStForPart.recentMessages.length,
        currentWakeConfig: st.wakeConfig,
        wakeSafety: ctx.computeWakeSafetyV2(st.wakeConfig),
        memory: effectiveMemory,
        participation: effectiveParticipation,
        slang: {
            enabled: ctx.cfg.slang?.enabled !== false,
            entries: slangList,
            block: buildSlangContext(ctx.slangEntries, ctx.cfg.slang?.injectMax ?? 8, key, {
                contextQuery: promptContextQuery,
            }),
        },
        stickers: (() => {
            const stickerAllowed = ctx.cfg.socialV2?.sticker?.enabled !== false;
            const stickerGate = stickerAllowed
                ? evaluateStickerTurnGate(st, ctx.cfg.socialV2?.sticker?.sendProbability)
                : { allowed: false, probability: 0 };
            if (stickerAllowed && !stickerGate.allowed) {
                return {
                    enabled: false,
                    blockedByProbability: true,
                    probability: stickerGate.probability,
                    total: 0,
                    context: '',
                    strategy: '本轮已按控制台表情包发送概率限制设为纯文字回合，请勿调用表情工具。',
                };
            }
            const shareCollectedAcrossGroups = ctx.cfg.socialV2?.sticker?.collect?.shareAcrossGroups === true;
            const visibleEntries = typeof ctx.getVisibleStickerEntries === 'function'
                ? ctx.getVisibleStickerEntries(ctx.stickerEntries, key)
                : filterStickerEntries(ctx.stickerEntries, {
                    includeBuiltin: ctx.cfg.socialV2?.sticker?.includeBuiltinStickers !== false,
                    currentKey: key,
                    shareCollectedAcrossGroups,
                });
            return {
                enabled: stickerAllowed,
                probability: stickerGate.probability,
                total: visibleEntries.length,
                context: ctx.cfg.socialV2?.sticker?.includeInPrompt !== false
                    ? buildStickerContext(visibleEntries, ctx.cfg.socialV2?.sticker?.promptMaxStickers ?? 8, key, {
                        includeBuiltin: ctx.cfg.socialV2?.sticker?.includeBuiltinStickers !== false,
                        shareCollectedAcrossGroups,
                    })
                    : '',
                strategy: ctx.cfg.socialV2?.sticker?.includeInPrompt !== false
                    ? buildStickerStrategyHint(stickerGate.probability)
                    : '',
            };
        })(),
        kaomoji: (() => {
            const kaomojiGate = evaluateKaomojiTurnGate(st, ctx.cfg.socialV2?.kaomoji);
            return {
                enabled: kaomojiGate.enabled,
                allowed: kaomojiGate.allowed,
                probability: kaomojiGate.probability,
                hint: buildKaomojiPromptLine(kaomojiGate),
            };
        })(),
        // 语音库摘要：让 AI 一开始就知道有哪些语音可发（真发之前用 qq_list_voices 看详情）。
        voices: ctx.cfg.socialV2?.voice?.enabled === false
            ? { enabled: false }
            : {
                enabled: true,
                total: ctx.voiceLibrary().length,
                names: ctx
                    .voiceLibrary()
                    .slice(0, 12)
                    .map((v) => v.name),
                maxSeconds: ctx.voiceCfg().maxSeconds,
                hint: '可用 qq_list_voices 查看语音库，再用 qq_send_voice 把其中一个当语音发出去',
            },
    });
    return true;
}
