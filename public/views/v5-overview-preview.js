const OV_LIVE_TOOL_LABELS = Object.freeze({
    qq_send_message: '发送消息',
    qq_send_group_message: '发送消息',
    qq_send_private_message: '发送私聊',
    qq_reply: '引用回复',
    qq_send_burst: '分段连发',
    qq_mark_read: '标记已读',
    qq_send_sticker: '表情包',
    qq_list_stickers: '挑选表情',
    qq_get_sticker_image: '查看表情',
    qq_collect_sticker: '收藏表情',
    qq_get_unread_messages: '查看未读',
    qq_get_recent_messages: '查看消息',
    qq_get_message_detail: '查看详情',
    qq_get_message_images: '看图',
    qq_get_message_video: '看视频',
    qq_get_message_audio: '听语音',
    qq_get_forward_msg: '看转发',
    qq_speak: '发送语音',
    qq_send_poke: '拍一拍',
    qq_react_emoji: '贴表情',
    qq_memory_append: '写入记忆',
    qq_memory_query: '回忆记忆',
    qq_memory_remove: '清理记忆',
    qq_shared_memory_list: '查看共享记忆',
    qq_shared_memory_add: '写入共享记忆',
    qq_search_history: '查历史',
    qq_get_history_context: '翻聊天记录',
    qq_send_self_image: '发自拍',
    qq_send_generated_image: '生成图片',
    qq_send_web_image: '搜图发送',
    qq_extract_and_send_video: '提取视频',
    qq_codex_generate_image: '绘图',
    qq_set_wake_config: '调整潜水',
    qq_social_state: '查看群态',
    qq_get_active_members: '查看活跃群友',
    qq_get_group_members: '查看群成员',
    qq_slang_query: '查黑话',
    qq_slang_submit: '记录黑话',
    qq_trpg_sheet: 'TRPG 跑团',
    qq_roll_dice: '掷骰子',
    bili_read_video: '看B站视频',
    bili_search_videos: '搜B站',
    bili_reply_comment: 'B站回复',
    bili_send_dm: 'B站私信',
    douyin_open: '看抖音',
    douyin_open_video: '刷抖音',
    douyin_observe: '看抖音画面',
    douyin_comment_video: '抖音评论',
});
const OV_LIVE_REPLY_TOOLS = new Set([
    'qq_send_message',
    'qq_send_group_message',
    'qq_send_private_message',
    'qq_reply',
    'qq_send_burst',
    'qq_send_sticker',
    'qq_speak',
    'qq_send_poke',
    'qq_react_emoji',
    'qq_send_self_image',
    'qq_send_generated_image',
    'qq_send_web_image',
    'qq_extract_and_send_video',
]);
function normalizeOvLiveToolName(toolName) {
    const raw = String(toolName || '').trim();
    if (!raw)
        return '';
    const idx = raw.lastIndexOf('__');
    return idx >= 0 ? raw.slice(idx + 2) : raw;
}
function translateOvLiveTool(toolName) {
    const base = normalizeOvLiveToolName(toolName);
    if (!base)
        return '调用工具';
    if (OV_LIVE_TOOL_LABELS[base])
        return OV_LIVE_TOOL_LABELS[base];
    if (base.startsWith('bili_'))
        return 'B站互动';
    if (base.startsWith('douyin_'))
        return '刷抖音';
    if (base.includes('memory'))
        return '读写记忆';
    if (base.includes('history'))
        return '查历史';
    if (base.includes('sticker'))
        return '表情包';
    if (base.includes('image'))
        return '处理图片';
    return '调用工具';
}
function isOvReplyTool(toolName) {
    return OV_LIVE_REPLY_TOOLS.has(normalizeOvLiveToolName(toolName));
}
function groupOverviewTurns(r) {
    const byTurn = new Map();
    const history = Array.isArray(r.history) ? r.history : [];
    for (const ev of history) {
        if (!ev || typeof ev !== 'object' || ev.type === 'model_changed')
            continue;
        const sessionKey = String(ev.key || ev.sessionId || '').trim();
        if (!sessionKey)
            continue;
        const turnKey = ev.turnId ? String(ev.turnId) : `${sessionKey}:turn`;
        const ts = Number(ev.ts) || 0;
        let item = byTurn.get(turnKey);
        if (!item) {
            item = {
                turnKey,
                sessionKey,
                model: '',
                ts,
                state: 'running',
                stateLabel: '思考中',
                didReply: false,
                replyPreview: '',
                replyText: '',
                displayLine: '正在思考…',
            };
            byTurn.set(turnKey, item);
        }
        if (ev.model)
            item.model = String(ev.model);
        if (ts > item.ts)
            item.ts = ts;
        const type = String(ev.type || '');
        const finishOverviewTurn = () => {
            item.state = 'done';
            if (ev.status === 'ABORTED') {
                item.stateLabel = '已中止';
                item.displayLine = '本轮已中止';
            }
            else {
                const respClean = cleanOvLiveSnippet(ev.response);
                const candidate = item.replyPreview || cleanOvLiveSnippet(item.replyText) || respClean;
                if (item.didReply || (candidate && !isOvDivingReceipt(candidate))) {
                    item.stateLabel = item.sessionKey === 'slang:learner' ? '已完成' : '已回复';
                    item.displayLine =
                        candidate && !isOvDivingReceipt(candidate)
                            ? candidate
                            : item.sessionKey === 'slang:learner'
                                ? '已完成黑话学习'
                                : '已完成本轮回复';
                }
                else {
                    item.stateLabel = item.sessionKey === 'slang:learner' ? '已完成' : '潜水';
                    item.displayLine = item.sessionKey === 'slang:learner' ? '已完成黑话学习' : '本轮选择潜水';
                }
            }
        };
        if (type === 'turn_start' || type === 'init' || type === 'thinking_delta') {
            item.state = 'running';
            item.stateLabel = '思考中';
            if (!item.replyText && !item.replyPreview) {
                item.displayLine = '正在思考…';
            }
        }
        else if (type === 'text_delta') {
            const delta = String(ev.delta ?? '');
            if (delta) {
                item.state = 'running';
                item.stateLabel = '回复中';
                item.replyText = (item.replyText + delta).slice(-180);
                const cleaned = cleanOvLiveSnippet(item.replyText);
                if (cleaned)
                    item.replyPreview = cleaned;
                item.displayLine = cleaned || '正在组织回复…';
            }
        }
        else if (type === 'tool_call') {
            item.state = 'running';
            const evTool = ev.toolName || ev.tool;
            const toolLabel = translateOvLiveTool(evTool);
            item.stateLabel = toolLabel;
            if (isOvReplyTool(evTool)) {
                item.didReply = true;
                const argText = extractOvToolReplyText(ev.args);
                if (argText)
                    item.replyPreview = argText;
            }
            item.displayLine = `正在${toolLabel}…`;
        }
        else if (type === 'tool_result') {
            const evTool = ev.toolName || ev.tool;
            const toolLabel = translateOvLiveTool(evTool);
            if (ev.isError) {
                item.displayLine = `${toolLabel}出错`;
            }
            else if (item.state === 'running') {
                item.stateLabel = '思考中';
                item.displayLine = item.replyPreview ? item.replyPreview : '正在思考…';
            }
        }
        else if (type === 'turn_end') {
            finishOverviewTurn();
        }
        else if (type === 'turn_error') {
            item.state = 'error';
            item.stateLabel = '出错';
            const errClean = cleanOvLiveSnippet(ev.error, 140);
            item.displayLine = errClean || '回合执行出错';
        }
        else if (type === 'turn_aborted') {
            item.state = 'error';
            item.stateLabel = '已中止';
            item.displayLine = '回合已被中止';
        }
    }
    return byTurn;
}
function showOverviewTurns(box, r) {
    const sessionNames = r.sessionNames || {};
    const byTurn = groupOverviewTurns(r);
    const sessions = Array.isArray(r.status?.sessions) ? r.status.sessions : [];
    const runningKeys = new Set();
    for (const s of sessions) {
        if (!s || !s.running)
            continue;
        const sk = String(s.key || s.sessionId || '').trim();
        if (!sk)
            continue;
        runningKeys.add(sk);
        const hasTurn = Array.from(byTurn.values()).some((it) => it.sessionKey === sk && it.state === 'running');
        if (!hasTurn) {
            const toolLabel = s.currentTool ? translateOvLiveTool(s.currentTool) : '';
            byTurn.set(`status:${sk}`, {
                turnKey: `status:${sk}`,
                sessionKey: sk,
                model: s.model ? String(s.model) : '',
                ts: Number(s.updatedAt) || Date.now(),
                state: 'running',
                stateLabel: toolLabel || '思考中',
                didReply: false,
                replyPreview: '',
                replyText: '',
                displayLine: toolLabel ? `正在${toolLabel}…` : '正在思考…',
            });
        }
    }
    for (const it of byTurn.values()) {
        if (it.state === 'running' && !runningKeys.has(it.sessionKey)) {
            it.state = 'done';
            const candidate = it.replyPreview || cleanOvLiveSnippet(it.replyText);
            if (it.didReply || (candidate && !isOvDivingReceipt(candidate))) {
                it.stateLabel = it.sessionKey === 'slang:learner' ? '已完成' : '已回复';
                it.displayLine =
                    candidate && !isOvDivingReceipt(candidate)
                        ? candidate
                        : it.sessionKey === 'slang:learner'
                            ? '已完成黑话学习'
                            : '已完成本轮回复';
            }
            else {
                it.stateLabel = it.sessionKey === 'slang:learner' ? '已完成' : '潜水';
                it.displayLine = it.sessionKey === 'slang:learner' ? '已完成黑话学习' : '本轮选择潜水';
            }
        }
    }
    const items = Array.from(byTurn.values())
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 1);
    const activeCount = Number.isFinite(Number(r.status?.activeTurns))
        ? Number(r.status.activeTurns)
        : runningKeys.size;
    const headBadge = document.getElementById('ovLiveBadge');
    if (headBadge) {
        headBadge.className = activeCount > 0 ? 'pill b' : 'pill';
        headBadge.textContent = activeCount > 0 ? `思考中 (${activeCount})` : '待命中';
    }
    const liveKickerIcon = '<svg class="lg-sf-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.6 3.5h10.8a1.4 1.4 0 0 1 1.4 1.4v5.4a1.4 1.4 0 0 1-1.4 1.4H6.2L3.1 14v-2.3H2.6a1.4 1.4 0 0 1-1.4-1.4V4.9a1.4 1.4 0 0 1 1.4-1.4Z"/></svg>';
    const nextHtml = items.length
        ? items
            .map((it) => {
            const name = summarizeOvLiveSessionName(it.sessionKey, sessionNames);
            const itemCls = it.state === 'running' ? ' is-running' : it.state === 'error' ? ' is-error' : '';
            const dotCls = it.state === 'running'
                ? 'ov-dot is-active is-pulse'
                : it.state === 'error'
                    ? 'ov-dot is-err'
                    : 'ov-dot is-ok';
            return (`<button type="button" class="ov-live-item${itemCls}" data-live-key="${esc(it.sessionKey)}" title="点击进入实时围观（${esc(it.stateLabel)}）">` +
                `<div class="ov-tile-kicker"><span>${liveKickerIcon} 最新动态</span><span class="ov-tile-kicker-right"><span class="ov-tile-time">${esc(formatOvLiveClock(it.ts))}</span><span class="ov-tile-arrow" aria-hidden="true">↗</span></span></div>` +
                `<div class="ov-tile-main"><i class="${dotCls}"></i><span class="ov-tile-val">${esc(name)}</span><span class="ov-tile-state">${esc(it.stateLabel)}</span></div>` +
                `<div class="ov-tile-sub"><span class="ov-tile-ellipsis" title="${esc(it.displayLine || '')}">${esc(it.displayLine || '—')}</span></div>` +
                `</button>`);
        })
            .join('')
        : '<button type="button" class="ov-live-item is-idle" data-live-open="1" title="点击进入实时围观">' +
            `<div class="ov-tile-kicker"><span>${liveKickerIcon} 最新动态</span><span class="ov-tile-kicker-right"><span class="ov-tile-time">—</span><span class="ov-tile-arrow" aria-hidden="true">↗</span></span></div>` +
            '<div class="ov-tile-main"><i class="ov-dot is-idle"></i><span class="ov-tile-val">安静待命中</span></div>' +
            '<div class="ov-tile-sub"><span class="ov-tile-ellipsis">收到消息后在此实时预览最新动态</span></div>' +
            '</button>';
    if (nextHtml !== __lastOvLivePreviewHtml) {
        __lastOvLivePreviewHtml = nextHtml;
        box.innerHTML = nextHtml;
    }
}
async function updateOverviewPreview(box) {
    if (!box.__catOvLiveDelegated) {
        box.__catOvLiveDelegated = true;
        box.addEventListener('click', (ev) => {
            const btn = ev.target?.closest?.('.ov-live-item[data-live-key], .ov-live-item[data-live-open]');
            if (!btn)
                return;
            const targetKey = btn.dataset.liveKey || '';
            setConsolePage('live', { focus: true });
            const sel = document.getElementById('liveSessionFilter');
            if (sel && targetKey) {
                const hasOpt = Array.from(sel.options || []).some((opt) => opt.value === targetKey);
                if (hasOpt) {
                    sel.value = targetKey;
                    sel.dispatchEvent(new Event('change'));
                }
            }
        });
    }
    __ovLivePreviewInFlight = true;
    try {
        const r = await api('/api/live/status');
        if (!r || typeof r !== 'object')
            return;
        showOverviewTurns(box, r);
    }
    catch {
        globalThis.noteFallback?.('overview-dashboard:fallback:refreshOverviewLivePreview.api');
    }
    finally {
        __ovLivePreviewInFlight = false;
    }
}
