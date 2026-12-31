import { allowsBackground } from '../v5/lite-runtime-mode.js';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import path from 'node:path';
import { runtimeResources } from './v5-resource-scope.js';
import { DEFAULT_NCM_CONFIG, createNcmTogetherManager, normalizeNcmConfig } from '../ncm-together.js';
import { createCompanionStateManager, normalizeCompanionConfig } from '../companion-state.js';
import { createAgyDailySchedule } from '../agy-daily-schedule.js';
import { createGroupStyleManager, normalizeGroupStyleConfig } from '../group-style.js';
import { createDouyinCdpController } from '../douyin-cdp.js';
import { DEFAULT_DOUYIN_CONFIG, createDouyinWatchManager, normalizeDouyinConfig } from '../douyin-watch.js';
import { SENSITIVE_RE } from '../sensitive.js';
import { messageOf } from './v5-companion-contracts.js';
export function createCompanionSources(ports, cfgInit) {
    const { STATE_DIR, getCfg, proxyAwareFetch, log, getSocialV2, getDshReady, getCurrentMode, convKey, isSessionAllowedInCurrentMode, pendingNcmEventByKey, ensureWakeableV2, getSocialV2State, sendWakePromptV2, readRoleState, ROOT, readRoleContent, getSelfDisplayName, refImageStore, getSemanticAux, atomicWriteJson, } = ports;
    cfgInit.ncm = normalizeNcmConfig(cfgInit.ncm ?? DEFAULT_NCM_CONFIG);
    const ncmTogether = createNcmTogetherManager({
        stateFile: path.join(STATE_DIR, 'ncm-together.json'),
        cacheDir: path.join(STATE_DIR, 'media-cache'),
        getConfig: () => {
            const ncm = getCfg().ncm;
            return allowsBackground() ? ncm : { ...ncm, processHookEnabled: false };
        },
        fetchImpl: proxyAwareFetch,
        log,
        onSoloClientOpened: async ({ openedAt, track }) => {
            const cfg = getCfg();
            const socialV2 = getSocialV2();
            if (!getDshReady() || getCurrentMode() !== 'reserved2' || socialV2.paused)
                return;
            const targetKey = cfg.ownerQQ ? convKey('private', cfg.ownerQQ, 'qq') : '';
            if (!targetKey || !isSessionAllowedInCurrentMode(targetKey))
                return;
            pendingNcmEventByKey.set(targetKey, { kind: 'solo_open', openedAt, track });
            ensureWakeableV2(getSocialV2State(targetKey), { key: targetKey });
            void sendWakePromptV2(targetKey, 'ncmSoloOpen').catch((cause) => fallbackChannel.publish('bridge.v5-companion-sources:notify:ncmTogether.sendWakePromptV2', cause));
        },
        onTrackChanged: async ({ songId, room, cachedCard }) => {
            const cfg = getCfg();
            const socialV2 = getSocialV2();
            if (!getDshReady() || getCurrentMode() !== 'reserved2' || socialV2.paused)
                return;
            const targetKey = cfg.ownerQQ ? convKey('private', cfg.ownerQQ, 'qq') : '';
            if (!targetKey || !isSessionAllowedInCurrentMode(targetKey))
                return;
            pendingNcmEventByKey.set(targetKey, { kind: 'track_change', songId, room, cachedCard });
            ensureWakeableV2(getSocialV2State(targetKey), { key: targetKey });
            void sendWakePromptV2(targetKey, 'ncmTrackChange').catch((cause) => fallbackChannel.publish('bridge.v5-companion-sources:notify:ncmTogether.sendWakePromptV2', cause));
        },
    });
    ncmTogether.syncProcessHook();
    globalThis.__qqCatStopNcm = () => ncmTogether.stopProcessHook?.();
    cfgInit.companion = normalizeCompanionConfig(cfgInit.companion);
    const companionState = createCompanionStateManager({
        bufferAutomaticWrites: true,
        stateDir: STATE_DIR,
        getConfig: () => getCfg().companion ?? {},
        getRoleName: () => {
            const r = readRoleState();
            return String(r?.role || '').trim() || getSelfDisplayName()?.trim() || '当前角色';
        },
        log,
    });
    const flushCompanion = () => {
        if (!companionState.flushPendingSync())
            log('[companion] 停机时无法保存状态，原文件已保留');
    };
    runtimeResources().register('storage', companionState, () => {
        process.off('exit', flushCompanion);
        flushCompanion();
    });
    process.once('exit', flushCompanion);
    const agyDailySchedule = createAgyDailySchedule({
        rootDir: ROOT,
        getRoleText: () => {
            const r = readRoleState();
            return r?.role ? readRoleContent(r.role) : '';
        },
        getRoleName: () => {
            const r = readRoleState();
            return String(r?.role || getSelfDisplayName() || '当前角色').trim() || '当前角色';
        },
        getStudioItems: () => refImageStore.list(),
        chatJsonFn: ({ systemPrompt, userPrompt, timeoutMs }) => {
            const sc = getCfg().semanticAux || {};
            const semanticAux = getSemanticAux();
            if (sc.backend === 'openai-compatible' && !String(sc.openaiBaseUrl || '').trim()) {
                return Promise.resolve(null);
            }
            if (!semanticAux || sc.enabled === false) {
                return Promise.resolve(null);
            }
            return semanticAux.chatJson({ systemPrompt, userPrompt, timeoutMs });
        },
        atomicWriteJson,
        log,
    });
    cfgInit.groupStyle = normalizeGroupStyleConfig(cfgInit.groupStyle);
    const groupStyleManager = createGroupStyleManager({
        stateDir: STATE_DIR,
        getConfig: () => getCfg().groupStyle ?? {},
        log,
    });
    return { companionState, agyDailySchedule, ncmTogether, groupStyleManager };
}
function safeChatReply(text, hasKnownTokenFragment) {
    const reply = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!reply || /\[SILENT\]/i.test(reply) || SENSITIVE_RE.test(reply) || hasKnownTokenFragment(reply))
        return '';
    return reply;
}
function createIncomingChat(ports, getWatch) {
    const { getSocialV2, getCfg, getSemanticAux, currentRoleHintV2, hasKnownTokenFragment, log, appendActivity, } = ports;
    return async (item, { cfg: dyCfg, roleName, isCurrent = () => true } = {}) => {
        if (!item?.recipientName || !item?.latestMessage)
            return;
        if (!dyCfg?.allowAutoReply || getSocialV2().paused)
            return;
        try {
            const sc = getCfg().semanticAux || {};
            const semanticAux = getSemanticAux();
            if (!semanticAux || (sc.backend === 'openai-compatible' && !String(sc.openaiBaseUrl || '').trim())) {
                return;
            }
            const roleCard = String(currentRoleHintV2() || '').slice(0, 1200);
            const speakerLabel = item.senderName || item.recipientName;
            const historyText = Array.isArray(item.recentMessages)
                ? item.recentMessages
                    .map((m) => `${m.fromMe ? roleName : m.senderName || speakerLabel}：${m.text}`)
                    .join('\n')
                : `${speakerLabel}：${item.latestMessage}`;
            const wv = item.watchedSharedVideo;
            const sharedVideoCtx = wv && (wv.title || wv.author)
                ? `对方刚分享了抖音视频卡片（你已先点开看完）：标题=${wv.title || '未知'}；作者=${wv.author || '未知'}；弹幕=${(wv.danmaku || []).slice(0, 5).join(' / ') || '无'}`
                : '';
            const inGroup = item.convType === 'group';
            const sceneLabel = inGroup
                ? `抖音群聊「${item.recipientName}」（群友「${speakerLabel}」@ 了你）`
                : `抖音私信「${item.recipientName}」`;
            const sys = [
                `你是「${roleName || '当前角色'}」，正在${sceneLabel}里自然聊天（仅返回严格 JSON，绝不调用任何工具）。`,
                roleCard ? `人设参考：\n${roleCard}` : '',
                '请基于对话上下文（若对方分享了视频请结合你刚看完的视频内容）写一句简短自然、口语化的中文回复（1~2句话，<=100字，不要自己手写 @ 前缀，系统在群聊会自动挂载真 @；不值得回就返回空字符串）。',
                '严格返回 JSON：{"reply":"..."}',
            ]
                .filter(Boolean)
                .join('\n');
            const usr = [`会话：${sceneLabel}`, sharedVideoCtx, `最近消息：\n${historyText}`]
                .filter(Boolean)
                .join('\n');
            const parsed = await semanticAux
                .chatJson({ systemPrompt: sys, userPrompt: usr, timeoutMs: 25000 })
                .catch(() => null);
            if (!isCurrent() || getSocialV2().paused)
                return;
            const rawReply = safeChatReply(parsed?.reply, hasKnownTokenFragment);
            if (!rawReply)
                return;
            const groupAutoMentions = inGroup && item.senderName
                ? [{ name: item.senderName, secUid: item.senderSecUid || '' }]
                : [];
            const sent = await getWatch().replyDirectMessage({
                recipientName: item.recipientName,
                conversationId: item.conversationId || '',
                convType: item.convType || '',
                text: rawReply,
                mentions: groupAutoMentions,
            });
            if (sent?.ok) {
                log(`[douyin-chat] 已自动回复「${item.recipientName}」：${rawReply}`);
                appendActivity(`抖音聊天 回复「${item.recipientName}」：${rawReply.slice(0, 30)}`);
            }
            else if (sent?.error) {
                log(`[douyin-chat] 跳过回复「${item.recipientName}」：${sent.error}`);
            }
        }
        catch (err) {
            log(`[douyin-chat] 生成抖音私信回复失败：${messageOf(err)}`);
        }
    };
}
export function createDouyinSources(ports, cfgInit, companionState) {
    const { STATE_DIR, getCfg, log, hasKnownTokenFragment, readRoleState, getSemanticAux, sharedMemory } = ports;
    cfgInit.douyin = normalizeDouyinConfig(cfgInit.douyin ?? DEFAULT_DOUYIN_CONFIG);
    const douyinCdp = createDouyinCdpController({
        stateDir: STATE_DIR,
        getConfig: () => getCfg().douyin,
        log,
    });
    const douyinWatch = createDouyinWatchManager({
        stateDir: STATE_DIR,
        cdp: douyinCdp,
        getConfig: () => getCfg().douyin,
        hasKnownTokenFragment,
        getRoleName: () => {
            const r = readRoleState();
            return String(r?.role || '当前角色').trim() || '当前角色';
        },
        decideFn: async ({ roleName, topTopics, state: dyState }) => {
            const sc = getCfg().semanticAux || {};
            const semanticAux = getSemanticAux();
            if (!semanticAux || (sc.backend === 'openai-compatible' && !String(sc.openaiBaseUrl || '').trim())) {
                return null;
            }
            const sys = [
                `你是「${roleName}」，正在专用浏览器里自己刷抖音（仅输出严格 JSON，绝不调用任何工具）。`,
                '请根据当前视频标题、作者与可见弹幕判断下一步动作与感受：',
                '- action: "next"（切下一条）| "continue"（再看一会）| "search"（按兴趣搜关键词）| "stop"（看够了停下）',
                '- topic: 1~8字兴趣主题标签；signal: "like"|"dislike"|"neutral"',
                '- comment: 一句符合人设的自然点评（<=40字）；worthSharing: 特别有趣值得写入跨端共享记忆时为 true，否则 false',
                '严格返回 JSON：{"action":"next","query":"","topic":"","signal":"neutral","comment":"","worthSharing":false}',
            ].join('\n');
            const usr = `已有兴趣=${topTopics}\n标题=${dyState.title || ''}\n作者=${dyState.author || ''}\n弹幕=${(dyState.danmaku || []).join(' / ') || '无'}`;
            return semanticAux.chatJson({ systemPrompt: sys, userPrompt: usr, timeoutMs: 25000 });
        },
        onShareToMemory: async (summary) => {
            try {
                companionState.recordRealActivity({
                    activity: `刷抖音看了：${String(summary || '').slice(0, 40)}`,
                    source: 'douyin',
                });
                companionState.nudgeMood({
                    dValence: 6,
                    dArousal: 4,
                    reason: '刷到有意思的抖音视频',
                    source: 'douyin',
                });
            }
            catch (cause) {
                fallbackChannel.publish('bridge.companion-and-slow-runtime:fallback:onShareToMemory.recordRealActivity', cause);
            }
            if (!getCfg().douyin?.syncToSharedMemory)
                return;
            try {
                sharedMemory.upsert({
                    content: summary,
                    visibility: 'public',
                    category: 'group_fun',
                    source: 'douyin',
                    canWriteOwner: true,
                });
            }
            catch (cause) {
                fallbackChannel.publish('bridge.companion-and-slow-runtime:write:onShareToMemory.upsert', cause);
            }
        },
        onIncomingChat: createIncomingChat(ports, () => douyinWatch),
        log,
    });
    if (allowsBackground())
        douyinWatch.syncChatPoller();
    return { douyinCdp, douyinWatch };
}
