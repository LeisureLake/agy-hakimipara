function shouldExpandLiveThinking() {
    const el = document.getElementById('liveExpandThinking');
    return el ? Boolean(el.checked) : true;
}
function shouldTranslateLiveThinking() {
    const el = document.getElementById('liveTranslateThinking');
    return el ? Boolean(el.checked) : true;
}
function stripLiveThinkingIdentifiers(text) {
    return String(text || '')
        .replace(/\bhttps?:\S+/gi, ' ')
        .replace(/\b(?:qq|wechat|bili|douyin|group|private|conv|session)[-_:]\S+/gi, ' ')
        .replace(/\b[A-Za-z0-9]*_[A-Za-z0-9_]+\b/g, ' ')
        .replace(/\b[a-z]+[A-Z][A-Za-z0-9]*\b/g, ' ');
}
function looksLikeEnglishThinking(text) {
    const s = String(text || '').trim();
    if (!s)
        return false;
    const prose = stripLiveThinkingIdentifiers(s);
    const proseLatinCount = (prose.match(/[A-Za-z]/g) || []).length;
    const cjkCount = (prose.match(/[\u4e00-\u9fff]/g) || []).length;
    if (proseLatinCount < 10)
        return false;
    const hasEnglishPhrase = /\b[A-Za-z]{2,}(?:'[A-Za-z]+)?\s+[A-Za-z]{1,}(?:'[A-Za-z]+)?\s+[A-Za-z]{2,}\b/.test(prose);
    const hasEnglishReasoningKw = /\b(?:the|and|for|with|that|this|from|user|let's|lets|should|need|will|check|reply|send|message|because|since|about|want|wants|asking|asked|thinking|response)\b/i.test(prose);
    if (hasEnglishPhrase || hasEnglishReasoningKw)
        return true;
    if (cjkCount >= 8 && cjkCount * 2 >= proseLatinCount)
        return false;
    return true;
}
const thinkingTranslateTimers = new WeakMap();
let nextThinkingTranslateSeq = 0;
function updateThinkingTitleBadge(preEl, stateTag = '') {
    const details = preEl?.closest?.('details.live-block-thinking');
    const titleEl = details?.querySelector?.('.live-thinking-title');
    if (!titleEl)
        return;
    const isStreaming = Boolean(details?.classList?.contains('is-thinking'));
    const base = isStreaming ? '🧠 正在思考中…' : '💭 思考过程';
    titleEl.textContent = stateTag ? `${base} · ${stateTag}` : base;
}
function applyThinkingBlockDisplay(preEl, previewEl) {
    if (!preEl)
        return;
    const orig = preEl.dataset?.origText ?? preEl.textContent ?? '';
    const zh = preEl.dataset?.zhText ?? '';
    const useZh = shouldTranslateLiveThinking() && Boolean(zh);
    const shown = useZh ? zh : orig;
    preEl.textContent = shown;
    if (previewEl) {
        previewEl.textContent = summarizeLiveThinkingTail(shown);
    }
    updateThinkingTitleBadge(preEl, useZh ? '已中译' : '');
}
function requestThinkingBlockTranslate(preEl, previewEl, { immediate = false, retryCount = 0 } = {}) {
    if (!preEl || !shouldTranslateLiveThinking())
        return;
    const orig = String(preEl.dataset?.origText ?? preEl.textContent ?? '');
    if (!looksLikeEnglishThinking(orig))
        return;
    if (preEl.dataset?.zhOrigSnapshot === orig && preEl.dataset?.zhText) {
        applyThinkingBlockDisplay(preEl, previewEl);
        return;
    }
    const prevTimer = thinkingTranslateTimers.get(preEl);
    if (prevTimer) {
        clearTimeout(prevTimer);
        thinkingTranslateTimers.delete(preEl);
    }
    const run = async () => {
        thinkingTranslateTimers.delete(preEl);
        if (!shouldTranslateLiveThinking())
            return;
        await translateLiveBlock(preEl, previewEl, retryCount);
    };
    if (immediate || (!preEl.dataset?.zhText && !preEl.dataset?.trSeq && orig.length >= 48)) {
        void run();
        return;
    }
    const timer = setTimeout(() => {
        void run();
    }, THINKING_TRANSLATE_DEBOUNCE_MS);
    thinkingTranslateTimers.set(preEl, timer);
}
function summarizeLiveThinkingTail(text) {
    const raw = String(text || '').trim();
    if (!raw)
        return '';
    const lines = raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    const last = lines.length ? lines[lines.length - 1] : raw;
    return last.length > 48 ? last.slice(0, 48) + '…' : last;
}
function retryLiveTranslation(preEl, previewEl, retryCount) {
    updateThinkingTitleBadge(preEl, preEl.dataset?.zhText ? '已中译' : '');
    if (retryCount < 1) {
        const rt = setTimeout(() => {
            requestThinkingBlockTranslate(preEl, previewEl, { immediate: true, retryCount: retryCount + 1 });
        }, 1500);
        thinkingTranslateTimers.set(preEl, rt);
    }
}
function renderLiveToolsSummary(view, el, list) {
    el.hidden = false;
    const expanded = Boolean(view.el?.classList.contains('is-tools-expanded'));
    const labels = [
        ...new Set(list
            .map((t) => String(t.label || '')
            .replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '')
            .trim())
            .filter(Boolean)),
    ];
    const preview = labels.slice(0, 4).join(' · ') + (labels.length > 4 ? ' …' : '');
    const failCount = list.filter((t) => t.isError).length;
    const sfWrench = '<svg class="lg-sf-ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/></svg>';
    el.innerHTML = `${sfWrench}<span>内部动作 ${list.length} 步（${esc(preview || '工具调用')}）${failCount ? ` · 失败 ${failCount}` : ''} · ${expanded ? '点击收起' : '点击展开详情'}</span>`;
}
const LIVE_TOOL_LABELS = Object.freeze({
    qq_get_recent_messages: '📖 读取群聊记录',
    qq_get_unread_messages: '📬 读取未读消息',
    qq_get_prompt: '🪪 加载角色与设定',
    qq_get_message_images: '🖼️ 查看图片',
    qq_get_message_video: '🎬 查看视频',
    qq_get_message_audio: '🎧 听取语音',
    qq_get_forward_msg: '📑 展开合并转发',
    qq_search_history: '🔎 检索历史消息',
    qq_get_history_context: '🕒 回溯上下文',
    qq_send_burst: '💬 发送回复',
    qq_send_message: '💬 发送消息',
    qq_send_group_message: '💬 发送群消息',
    qq_send_private_message: '💬 发送私聊消息',
    qq_reply: '💬 引用回复',
    qq_speak: '🔊 发送语音',
    qq_send_sticker: '🖼️ 发送表情包',
    qq_send_self_image: '📸 发送自拍图',
    qq_send_generated_image: '🎨 发送生成图',
    qq_send_web_image: '🖼️ 发送网络图',
    qq_extract_and_send_video: '🎬 提取外链视频',
    qq_codex_generate_image: '🎨 绘制图片',
    qq_list_stickers: '🗂️ 查看可用表情',
    qq_collect_sticker: '⭐ 收藏群友表情',
    qq_send_poke: '👉 拍一拍',
    qq_react_emoji: '✨ 回应表情',
    qq_mark_read: '✅ 标记已读',
    qq_set_wake_config: '🌙 调整潜水状态',
    qq_wait_for_messages: '👂 沉睡前观察',
    qq_social_state: '📊 查看会话状态',
    qq_memory_append: '📝 写入记忆',
    qq_memory_query: '🧠 回忆检索',
    qq_shared_memory_list: '🔗 读取共享记忆',
    qq_shared_memory_add: '🔗 写入共享记忆',
    qq_slang_query: '🗣️ 查询群黑话',
    qq_slang_submit: '📚 提交新黑话',
    qq_roll_dice: '🎲 跑团掷骰',
    qq_trpg_sheet: '📜 读写跑团卡',
    qq_schedule_view: '🗓️ 查看今日日程',
    qq_schedule_adjust: '🗓️ 调整今日安排',
    qq_reminder_add: '⏰ 添加提醒',
    qq_reminder_list: '⏰ 查看提醒',
    qq_reminder_remove: '⏰ 移除提醒',
    web_search: '🌐 联网求真搜索',
    web_fetch: '🌐 读取网页内容',
    bili_send_dm: '📺 发送B站私信',
    bili_reply_comment: '📺 回复B站评论',
    douyin_comment_video: '🎵 评论抖音视频',
    douyin_reply_dm: '🎵 回复抖音私信',
    invoke_subagent: '🤖 调度子代理',
});
function isImageSubagentCall(toolName, rawArgs) {
    const norm = normalizeLiveToolName(toolName);
    if (norm !== 'invoke_subagent')
        return false;
    let args = rawArgs;
    if (typeof args === 'string') {
        try {
            args = JSON.parse(args);
        }
        catch {
            args = {};
        }
    }
    const tn = String(args?.TypeName || args?.typeName || args?.type_name || '')
        .trim()
        .toLowerCase();
    return tn === 'image-generator';
}
function finalizeActiveThinkingBlock(view) {
    if (!view)
        return;
    const activeEl = view.activeThinkingEl;
    const previewEl = view.activeThinkingPreviewEl;
    if (view.activeThinkingDetails)
        view.activeThinkingDetails.classList.remove('is-thinking');
    if (view.activeThinkingTitleEl) {
        const hasZh = shouldTranslateLiveThinking() && Boolean(activeEl?.dataset?.zhText);
        view.activeThinkingTitleEl.textContent = hasZh ? '💭 思考过程 · 已中译' : '💭 思考过程';
    }
    if (activeEl) {
        activeEl.classList.remove('live-streaming');
        requestThinkingBlockTranslate(activeEl, previewEl, { immediate: true });
    }
}
function liveFormatJson(value) {
    if (value === undefined || value === null || value === '')
        return '';
    if (typeof value === 'string') {
        try {
            return JSON.stringify(JSON.parse(value), null, 2);
        }
        catch {
            return value;
        }
    }
    try {
        return JSON.stringify(value, null, 2);
    }
    catch {
        return String(value);
    }
}
function liveSummarizeArgs(toolName, args) {
    if (args === undefined || args === null || args === '')
        return '';
    try {
        const s = typeof summarizeToolArgs === 'function' ? summarizeToolArgs(toolName, args) : '';
        if (s)
            return s.length > 90 ? s.slice(0, 90) + '…' : s;
    }
    catch {
        globalThis.noteFallback?.('live:fallback:liveSummarizeArgs.summarizeToolArgs');
    }
    const raw = typeof args === 'string'
        ? args
        : (() => {
            try {
                return JSON.stringify(args);
            }
            catch {
                return String(args);
            }
        })();
    return raw.length > 90 ? raw.slice(0, 90) + '…' : raw;
}
function appendLiveThinking(view, ev) {
    const delta = String(ev.delta ?? '');
    if (!delta)
        return;
    view.running = true;
    view.statusPill.className = 'pill b';
    view.statusPill.textContent = '思考中';
    if (view.lastBlockType !== 'thinking' || !view.activeThinkingEl) {
        clearLiveStreamingMarkers(view);
        const details = document.createElement('details');
        details.className = 'live-block-thinking is-thinking';
        details.open = shouldExpandLiveThinking();
        const summary = document.createElement('summary');
        const titleEl = document.createElement('span');
        titleEl.className = 'live-thinking-title';
        titleEl.textContent = '🧠 正在思考中…';
        const previewEl = document.createElement('span');
        previewEl.className = 'live-thinking-preview';
        const metaEl = document.createElement('span');
        metaEl.className = 'live-thinking-meta';
        metaEl.textContent = '0 字';
        summary.append(titleEl, previewEl, metaEl);
        const body = document.createElement('div');
        body.className = 'live-block-thinking-body live-streaming';
        details.append(summary, body);
        view.bodyEl.appendChild(details);
        view.activeThinkingEl = body;
        view.activeThinkingEl.dataset.origText = '';
        view.activeThinkingDetails = details;
        view.activeThinkingTitleEl = titleEl;
        view.activeThinkingPreviewEl = previewEl;
        view.activeThinkingMetaEl = metaEl;
        view.activeThinkingChars = 0;
        view.activeTextEl = null;
        view.lastBlockType = 'thinking';
    }
    const nextOrig = (view.activeThinkingEl.dataset.origText || '') + delta;
    view.activeThinkingEl.dataset.origText = nextOrig;
    view.activeThinkingChars = nextOrig.length;
    applyThinkingBlockDisplay(view.activeThinkingEl, view.activeThinkingPreviewEl);
    if (view.activeThinkingMetaEl) {
        view.activeThinkingMetaEl.textContent = `${view.activeThinkingChars} 字`;
    }
    view.activeThinkingEl.scrollTop = view.activeThinkingEl.scrollHeight;
    if (shouldTranslateLiveThinking() && !thinkingTranslateTimers.has(view.activeThinkingEl)) {
        requestThinkingBlockTranslate(view.activeThinkingEl, view.activeThinkingPreviewEl, { immediate: false });
    }
    updateLiveTurnActivityBar(view, `正在思考中（已生成 ${view.activeThinkingChars} 字）`, { show: true });
    ensureLiveActivityTicker();
    return true;
}
function appendLiveText(view, ev) {
    const delta = String(ev.delta ?? '');
    if (!delta)
        return;
    view.hasTextDelta = true;
    view.running = true;
    view.statusPill.className = 'pill b';
    view.statusPill.textContent = '回复中';
    if (view.lastBlockType !== 'text' || !view.activeTextEl) {
        clearLiveStreamingMarkers(view);
        const bubble = document.createElement('div');
        bubble.className = 'live-block-text live-streaming';
        view.bodyEl.appendChild(bubble);
        view.activeTextEl = bubble;
        view.activeThinkingEl = null;
        view.activeThinkingDetails = null;
        view.activeThinkingTitleEl = null;
        view.activeThinkingPreviewEl = null;
        view.activeThinkingMetaEl = null;
        view.lastBlockType = 'text';
    }
    view.activeTextEl.textContent += delta;
    updateLiveTurnActivityBar(view, '正在输出回复…', { show: true });
    ensureLiveActivityTicker();
    return true;
}
function attachLiveTool(view, ev) {
    clearLiveStreamingMarkers(view);
    view.running = true;
    view.lastBlockType = 'tool';
    view.activeTextEl = null;
    view.activeThinkingEl = null;
    view.activeThinkingDetails = null;
    view.activeThinkingTitleEl = null;
    view.activeThinkingPreviewEl = null;
    view.activeThinkingMetaEl = null;
    view.statusPill.className = 'pill b';
    view.statusPill.textContent = '工具中';
    const toolLabel = translateLiveToolName(ev.toolName, ev.args);
    if (isImageSubagentCall(ev.toolName, ev.args)) {
        view.imageSubagentCalled = true;
        renderLiveDecisionBox(view, { final: false });
    }
    updateLiveTurnActivityBar(view, `正在执行：${toolLabel}…`, { show: true });
    ensureLiveActivityTicker();
    const card = document.createElement('details');
    card.className = 'live-tool-card';
    const summary = document.createElement('summary');
    const pill = document.createElement('span');
    pill.className = 'pill b';
    pill.textContent = '执行中';
    const nameEl = document.createElement('code');
    nameEl.textContent = toolLabel;
    nameEl.title = String(ev.toolName || 'tool');
    const argPreview = document.createElement('span');
    argPreview.className = 'live-tool-summary-arg';
    argPreview.textContent = liveSummarizeArgs(ev.toolName, ev.args);
    const durEl = document.createElement('span');
    durEl.className = 'live-tool-dur';
    summary.append(pill, nameEl, argPreview, durEl);
    const detail = document.createElement('div');
    detail.className = 'live-tool-detail';
    const argLabel = document.createElement('div');
    argLabel.className = 'live-tool-detail-label';
    argLabel.textContent = '调用参数';
    const argPre = document.createElement('pre');
    argPre.textContent = liveFormatJson(ev.args) || '{}';
    detail.append(argLabel, argPre);
    card.append(summary, detail);
    appendLiveToolCard(view, card);
    const spokenTexts = extractLiveSpokenEntries(ev.toolName, ev.args);
    const spokenRefs = spokenTexts.map((text) => ({ text, failed: false }));
    if (spokenRefs.length) {
        view.spokenEntries.push(...spokenRefs);
        renderLiveDecisionBox(view, { final: false });
    }
    const toolMeta = { rawName: String(ev.toolName || ''), label: toolLabel, done: false, isError: false };
    view.toolsList.push(toolMeta);
    updateLiveToolsSummary(view);
    view.openTools.push({
        toolName: String(ev.toolName || ''),
        card,
        pill,
        durEl,
        detail,
        done: false,
        spokenRefs,
        toolMeta,
    });
}
function finishLiveTool(view, ev) {
    const tName = String(ev.toolName || '');
    let entry = [...view.openTools].reverse().find((x) => !x.done && (!tName || x.toolName === tName));
    if (!entry)
        entry = [...view.openTools].reverse().find((x) => !x.done);
    const isErr = Boolean(ev.isError || ev.error);
    const durText = Number.isFinite(Number(ev.durationSeconds)) ? `${Number(ev.durationSeconds).toFixed(2)}s` : '';
    const outText = ev.error
        ? typeof ev.error === 'string'
            ? ev.error
            : liveFormatJson(ev.error)
        : liveFormatJson(ev.output);
    if (entry) {
        entry.done = true;
        if (entry.toolMeta) {
            entry.toolMeta.done = true;
            entry.toolMeta.isError = isErr;
        }
        if (Array.isArray(entry.spokenRefs) && entry.spokenRefs.length) {
            for (const ref of entry.spokenRefs)
                ref.failed = isErr;
            renderLiveDecisionBox(view, { final: !view.running });
        }
        entry.pill.className = 'pill ' + (isErr ? 'r' : 'g');
        entry.pill.textContent = isErr ? '失败/拦截' : '完成';
        if (durText)
            entry.durEl.textContent = durText;
        if (isErr) {
            entry.card.classList.add('is-error');
            entry.card.open = true;
        }
        const resLabel = document.createElement('div');
        resLabel.className = 'live-tool-detail-label';
        resLabel.textContent = isErr ? '错误 / 拦截输出' : '返回结果';
        const resPre = document.createElement('pre');
        resPre.textContent = outText || '（空）';
        entry.detail.append(resLabel, resPre);
        updateLiveToolsSummary(view);
    }
    else {
        const toolLabel = translateLiveToolName(tName);
        const card = document.createElement('details');
        card.className = 'live-tool-card' + (isErr ? ' is-error' : '');
        if (isErr)
            card.open = true;
        const summary = document.createElement('summary');
        const pill = document.createElement('span');
        pill.className = 'pill ' + (isErr ? 'r' : 'g');
        pill.textContent = isErr ? '失败/拦截' : '返回';
        const nameEl = document.createElement('code');
        nameEl.textContent = toolLabel;
        nameEl.title = tName || 'tool';
        const durEl = document.createElement('span');
        durEl.className = 'live-tool-dur';
        durEl.textContent = durText;
        summary.append(pill, nameEl, durEl);
        const detail = document.createElement('div');
        detail.className = 'live-tool-detail';
        const resPre = document.createElement('pre');
        resPre.textContent = outText || '（空）';
        detail.appendChild(resPre);
        card.append(summary, detail);
        appendLiveToolCard(view, card);
        view.toolsList.push({ rawName: tName, label: toolLabel, done: true, isError: isErr });
        updateLiveToolsSummary(view);
    }
    if (view.running && !view.openTools.some((x) => !x.done)) {
        view.statusPill.className = 'pill b';
        view.statusPill.textContent = '思考中';
        updateLiveTurnActivityBar(view, `${translateLiveToolName(tName)}已完成，继续思考中…`, { show: true });
    }
}
function failLiveTurn(view, ev) {
    clearLiveStreamingMarkers(view);
    view.running = false;
    updateLiveTurnActivityBar(view, '', { show: false });
    stopLiveActivityTickerIfIdle();
    view.el.classList?.remove('is-running', 'is-done', 'is-aborted');
    view.el.classList?.add('is-error');
    view.statusPill.className = 'pill r';
    view.statusPill.textContent = '出错';
    const errBox = document.createElement('div');
    errBox.className = 'live-turn-error';
    errBox.textContent = String(ev.error || '回合执行出错');
    view.bodyEl.appendChild(errBox);
    renderLiveDecisionBox(view, { final: true, aborted: true });
}
function abortLiveTurn(view, ev) {
    clearLiveStreamingMarkers(view);
    view.running = false;
    updateLiveTurnActivityBar(view, '', { show: false });
    stopLiveActivityTickerIfIdle();
    view.el.classList?.remove('is-running', 'is-done', 'is-error');
    view.el.classList?.add('is-aborted');
    view.statusPill.className = 'pill r';
    view.statusPill.textContent = '已中止';
    const abortBox = document.createElement('div');
    abortBox.className = 'live-turn-error';
    abortBox.textContent = String(ev.error || '回合已被中止');
    view.bodyEl.appendChild(abortBox);
    renderLiveDecisionBox(view, { final: true, aborted: true });
}
