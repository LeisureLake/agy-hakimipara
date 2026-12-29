/**
 * 控制台总览页可观测性仪表盘、并发监控与实时动态预览子视图 (public/views/overview-dashboard.js)
 *
 * 从 `public/views/router.js` 拆出并注册至 `window.HakimiViews`。
 */
function formatObsMs(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0)
        return '—';
    return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 1 : 2)}s` : `${Math.round(n)}ms`;
}
function formatObsUptime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0)
        return `${h}h ${m}m ${r}s`;
    if (m > 0)
        return `${m}m ${r}s`;
    return `${r}s`;
}
function renderObservabilityCard(obs) {
    if (!obs || typeof obs !== 'object')
        return;
    const upEl = document.getElementById('obsUptimeText');
    if (upEl) {
        const qb = obs.quotaBrake;
        const baseText = formatObsUptime(obs.uptimeSec);
        upEl.textContent = qb && qb.active ? `${baseText} · ⚠️ 额度保护降档中` : baseText;
        if (qb && qb.active && qb.reason)
            upEl.title = `额度自动刹车生效：${qb.reason}`;
        else
            upEl.removeAttribute?.('title');
    }
    const t = obs.turns || {};
    const lat = obs.latency || {};
    const mem = obs.memory || {};
    const statMemEl = document.getElementById('ovStatMem');
    if (statMemEl) {
        statMemEl.textContent =
            Number.isFinite(Number(mem.rssMb)) && Number(mem.rssMb) > 0 ? `${Number(mem.rssMb).toFixed(0)}MB` : '—';
    }
    const statTurnsEl = document.getElementById('ovStatTurns');
    if (statTurnsEl) {
        statTurnsEl.textContent = `${t.replied || 0} / ${t.silent || 0}`;
    }
    const statRateEl = document.getElementById('ovStatRate');
    if (statRateEl) {
        const hasRate = t.replyRatePct != null;
        statRateEl.textContent = hasRate ? `${t.replyRatePct}%` : '—';
        const rateChip = statRateEl.closest('.ov-stat-chip');
        if (rateChip)
            rateChip.hidden = !hasRate;
    }
    const statLatEl = document.getElementById('ovStatLat');
    if (statLatEl) {
        const hasLat = lat.sampleCount > 0;
        statLatEl.textContent = hasLat ? formatObsMs(lat.avgMs) : '—';
        const latChip = statLatEl.closest('.ov-stat-chip');
        if (latChip)
            latChip.hidden = !hasLat;
    }
    const ffMod = (Array.isArray(obs.modules) ? obs.modules : []).find((m) => m && m.id === 'ffmpeg');
    if (ffMod) {
        renderFfmpegCapabilityStatus({ available: Boolean(ffMod.ok), detail: ffMod.detail || '' });
    }
    renderClientLsSpeedupPanel(obs.clientLsSpeedup || null, __ovLastSocialV2Config);
}
function renderConcurrencyPanel(data, perf) {
    const el = (id) => document.getElementById(id);
    if (!el('ovLoadTitle'))
        return;
    const { live, peak, stages, top } = data || {};
    const loop = data?.loop == null ? '待采样' : data.loop + ' ms';
    el('ovLoadTitle').textContent = live
        ? '多群并发 · ' + live.lanes + ' 个活跃会话 · ' + live.mux + ' 帧排队 · 主线程延迟 P95 ' + loop
        : '多群并发 · 暂无监控数据';
    const cardsChanged = overviewDataChanged(el('ovLoadCards'), [live, peak]);
    const stagesChanged = overviewDataChanged(el('ovLoadStages'), live ? [stages, perf?.stages] : null);
    const groupsChanged = overviewDataChanged(el('ovLoadGroups'), live ? top : null);
    if (cardsChanged)
        el('ovLoadCards').replaceChildren();
    if (stagesChanged)
        el('ovLoadStages').replaceChildren();
    if (groupsChanged)
        el('ovLoadGroups').replaceChildren();
    el('ovLoadInfo').textContent = live
        ? '本次运行累计合并 ' +
            data.merged +
            ' 帧 · 暂停读取 ' +
            data.pauses +
            ' 次 · 文字优先调度 ' +
            (data.promotions ?? 0) +
            ' 次 · 轨迹复用 ' +
            (data.trajectoryHits ?? 0) +
            ' / ' +
            (data.trajectoryReads ?? 0) +
            ' 次 · 并发指标各保留最近 ' +
            data.cap +
            ' 条 · 主线程按 20 ms 采样，约每分钟重置'
        : '';
    if (!live)
        return;
    if (cardsChanged)
        for (const [key, title] of [
            ['intake', '处理中入站'],
            ['slots', '使用中槽位'],
            ['heavy', '图片回合'],
            ['lanes', '活跃会话'],
            ['mux', '待处理帧'],
        ]) {
            const card = document.createElement('div');
            card.className = 'lg-inset-box';
            card.style.cssText = 'padding:10px;border-radius:10px';
            const number = document.createElement('strong');
            number.style.cssText = 'display:block;font-size:1.4em;font-variant-numeric:tabular-nums';
            Object.assign(number, { textContent: live[key] });
            const hint = document.createElement('div');
            hint.className = 'meta';
            hint.textContent = '峰值 ' + peak[key];
            card.append(title, number, hint);
            el('ovLoadCards').append(card);
        }
    function row(id, values) {
        const tr = document.createElement('tr');
        values.forEach((value, i) => {
            const td = document.createElement('td');
            if (!i)
                td.style.textAlign = 'left';
            Object.assign(td, { textContent: value ?? '—' });
            tr.append(td);
        });
        el(id).append(tr);
    }
    if (stagesChanged)
        for (const [key, title] of [
            ['voiceMs', '语音转写'],
            ['intakeQueueMs', '入站保序'],
            ['muxQueueMs', '事件排队'],
            ['slotWaitMs', '等待模型槽位'],
            ['textSlotWaitMs', '文字等槽'],
            ['imageSlotWaitMs', '图片等槽'],
            ['longSlotWaitMs', '长上下文等槽'],
            ['backgroundSlotWaitMs', '后台等槽'],
            ['slotHeldMs', '槽位占用'],
            ['requestToReadyMs', '请求至首条就绪'],
            ['trajectoryBytes', '轨迹大小'],
            ['trajectoryParseMs', '轨迹解析'],
        ]) {
            const stats = stages[key] ?? perf?.stages?.[key];
            const fmt = (n) => (key === 'trajectoryBytes' ? (n / 1024).toFixed(1) + ' KiB' : n + ' ms');
            row('ovLoadStages', [title, stats && fmt(stats.p50), stats && fmt(stats.p95), stats?.n ?? 0]);
        }
    if (!groupsChanged)
        return;
    if (!top.length)
        row('ovLoadGroups', ['等待首条回执', null, null, null, 0]);
    for (const group of top)
        row('ovLoadGroups', [group.label, group.wait?.p95, group.model?.p95, group.total.p95, group.total.n]);
}
function renderQqFirstReply(cohorts) {
    const target = document.getElementById('ovQqFirstReply');
    if (!overviewDataChanged(target, cohorts))
        return;
    if (!cohorts?.length) {
        target.textContent = '暂无可比较的首条回复回执。';
        return;
    }
    const sections = [];
    for (const [backend, mode] of [
        ['agy-cli', 'CLI'],
        ['client-ls', '免 CLI'],
    ]) {
        for (const [conversation, kind] of [
            ['first', '新会话'],
            ['continued', '续聊'],
            ['unknown', '会话状态未知'],
        ]) {
            const cohort = cohorts.find((item) => item.backend === backend && item.conversation === conversation);
            if (!cohort)
                continue;
            const block = document.createElement('details');
            const heading = document.createElement('summary');
            heading.textContent = mode + ' · ' + kind + ' · ' + cohort.n + ' 条' + (cohort.n < 20 ? '（样本少）' : '');
            const table = document.createElement('table');
            table.style.cssText = 'width:100%;text-align:right;font-variant-numeric:tabular-nums';
            function appendRow(parent, cells, tag) {
                const tr = document.createElement('tr');
                for (const value of cells) {
                    const cell = document.createElement(tag);
                    if (!tr.firstChild)
                        cell.style.textAlign = 'left';
                    Object.assign(cell, { textContent: value });
                    tr.append(cell);
                }
                parent.append(tr);
            }
            const header = document.createElement('thead');
            appendRow(header, ['阶段', 'P50', 'P95', '样本'], 'th');
            const body = document.createElement('tbody');
            for (const [key, name] of [
                ['inboundMs', '接收至调度'],
                ['mergeMs', '合并等待'],
                ['wakeToRequestMs', '唤醒至请求'],
                ['firstTextMs', '请求至首段文本'],
                ['textToReadyMs', '首段文本至回复就绪'],
                ['sendQueueMs', '就绪至发送'],
                ['oneBotMs', 'OneBot 发送至确认'],
                ['totalMs', '收到至确认'],
            ]) {
                const stat = cohort.stages?.[key];
                appendRow(body, [name, stat?.p50 ?? '—', stat?.p95 ?? '—', stat?.n ?? 0], 'td');
            }
            table.append(header, body);
            block.append(heading, table);
            sections.push(block);
        }
    }
    const open = Array.from(target.children)
        .filter((el) => el.open)
        .map((el) => el.firstChild.textContent.split(' · ').slice(0, 2).join(' · '));
    for (const section of sections) {
        section.open = open.includes(section.firstChild.textContent.split(' · ').slice(0, 2).join(' · '));
    }
    target.replaceChildren(...sections);
}
// Retain only the last rendered values, scoped to the current DOM node.
function overviewDataChanged(target, values) {
    if (!target)
        return false;
    const snapshots = (overviewDataChanged.snapshots ??= new WeakMap());
    const next = JSON.stringify(values ?? null);
    if (snapshots.get(target) === next)
        return false;
    snapshots.set(target, next);
    return true;
}
function renderClientLsSpeedupPanel(cls, socialV2Cfg) {
    renderConcurrencyPanel(cls?.concurrency, cls?.performance);
    const badgeEl = document.getElementById('ovClsBadge');
    if (!badgeEl)
        return;
    const setChip = (id, val) => {
        const el = document.getElementById(id);
        if (el && el.textContent !== String(val))
            Object.assign(el, { textContent: val });
    };
    const perf = cls?.performance;
    renderQqFirstReply(perf?.qqFirstReply);
    const rows = document.getElementById('ovChainRows');
    if (rows) {
        renderChainSummary(perf, setChip);
        renderChainDetails(rows, perf, setChip);
    }
    const transcript = cls?.transcriptSource;
    setChip('ovClsTranscriptSource', transcript?.samples
        ? '日志 ' +
            transcript.disk +
            ' · RPC ' +
            transcript.trajectory +
            ' · 无正文 ' +
            transcript.noText +
            ' · 监听报错 ' +
            transcript.watchErrorTurns
        : '—');
    if (cls && typeof cls === 'object') {
        const stages = cls.stages || {};
        const fmtMs = (ms) => (Number(ms) > 0 ? formatObsMs(Number(ms)) : '—');
        setChip('ovClsRpcMs', fmtMs(stages.rpcDispatchP50Ms));
        setChip('ovClsFirstDeltaMs', fmtMs(stages.firstDeltaP50Ms));
        setChip('ovClsFirstText', stages.firstTextCount
            ? `${fmtMs(stages.firstTextP50Ms)} / ${fmtMs(stages.firstTextP95Ms)} · ${stages.firstTextCount} 轮`
            : '—');
        const tools = cls.tools;
        setChip('ovClsToolUsage', tools?.turns ? `${tools.noToolTurns} / ${tools.turns} · ${tools.steps} / ${tools.calls}` : '—');
        setChip('ovClsFirstBubbleMs', stages.firstBubbleP50Ms ? `${fmtMs(stages.firstBubbleP50Ms)} / ${fmtMs(stages.firstBubbleP95Ms)}` : '—');
        const d = cls.delivery;
        setChip('ovDeliveryTotal', d?.sampleCount ? `${fmtMs(d.endToEndMs.p50)} / ${fmtMs(d.endToEndMs.p95)} · ${d.sampleCount} 轮` : '—');
        const byScene = Object.entries({ private: '私聊', group: '群聊', image: '含图', text: '纯文字' })
            .filter(([key]) => d?.breakdown?.[key]?.sampleCount)
            .map(([key, label]) => {
            const row = d.breakdown[key];
            return `${label} ${fmtMs(row.p50)} / ${fmtMs(row.p95)}（${row.sampleCount}）`;
        });
        setChip('ovDeliveryBreakdown', byScene.join(' · ') || '—');
        setChip('ovDeliveryRetry', d?.retryCount ? `${d.retryCount} 次 · ${fmtMs(d.retryWaitMs.p50)} / ${fmtMs(d.retryWaitMs.p95)}` : '—');
        setChip('ovDeliveryParts', d?.sampleCount
            ? [d.intakeMs, d.debounceMs, d.prepareMs, d.queueMs].map((x) => x.p50).join(' / ') + ' ms'
            : '—');
        setChip('ovDeliveryOutbound', d?.outboundCount
            ? [d.beforeSendMs, d.sendQueueMs, d.transportMs].map((x) => `${x.p50} / ${x.p95}`).join(' · ') + ' ms'
            : '—');
        setChip('ovClsTotalMs', fmtMs(stages.totalTurnP50Ms));
        const savedMs = Number(cls.savedLeadMs) || 0;
        setChip('ovClsSavedMs', savedMs > 0 ? `-${formatObsMs(savedMs)}` : '—');
        const streamTurns = Number(cls.streamedFirstBubbleTurns) || 0;
        const splitTurns = Number(cls.sentenceSplitStreamTurns) || 0;
        setChip('ovClsStreamRate', cls.streamHitRatePct != null ? `${cls.streamHitRatePct}% (${streamTurns}轮 / 标点${splitTurns})` : '—');
        if (Number(stages.firstBubbleP50Ms) > 0) {
            const savedTxt = savedMs > 0 ? ` · 提前 ${formatObsMs(savedMs)}` : '';
            badgeEl.textContent = `首泡 P50 ${formatObsMs(stages.firstBubbleP50Ms)}${savedTxt}`;
        }
        else if (Number(stages.totalTurnP50Ms) > 0) {
            badgeEl.textContent = `整轮 P50 ${formatObsMs(stages.totalTurnP50Ms)}`;
        }
        else {
            badgeEl.textContent = '极速链路已就绪';
        }
    }
    const fp = socialV2Cfg && typeof socialV2Cfg === 'object' && socialV2Cfg.fastPath ? socialV2Cfg.fastPath : null;
    setChip('ovClsCompactStatus', fp?.simpleQuestionCompact !== false && (fp?.enabled === false || fp?.promptDiet === false)
        ? '暂未生效，需开启极速链路和同会话增量瘦身。'
        : '');
    document.querySelectorAll('input[data-cls-fp]').forEach((chk) => {
        const key = chk.getAttribute('data-cls-fp');
        if (!key || chk.disabled)
            return;
        if (fp)
            chk.checked = fp[key] !== false;
    });
}
function renderChainSummary(perf, setChip) {
    const c = perf?.counts || {};
    const total = perf?.stages?.endToEndMs;
    setChip('ovChainSummary', total
        ? '全链路耗时 · 首泡确认 P50 / P95 为 ' + total.p50 + ' / ' + total.p95 + ' ms · ' + total.n + ' 条'
        : '全链路耗时 · 暂无完整回执');
    const trend = perf?.replyTrend;
    const compare = (key) => {
        const diff = Math.round(trend.recent[key] - trend.previous[key]);
        return (trend.previous[key] + ' → ' + trend.recent[key] + ' ms（' + (diff > 0 ? '+' : '') + diff + '）');
    };
    setChip('ovReplyTrend', trend
        ? '首条确认 · 前 20 条 → 最近 20 条 · P50 ' + compare('p50') + ' · P95 ' + compare('p95')
        : '累计 40 条有完整时间记录的成功回复后显示耗时趋势。');
    const segments = [];
    const receipts = [];
    for (const [axis, key, label] of [
        ['chat', 'private', '私聊'],
        ['chat', 'group', '群聊'],
        ['content', 'text', '文字'],
        ['content', 'image', '图片'],
        ['conversation', 'first', '新会话'],
        ['conversation', 'continued', '续聊'],
        ['backend', 'openai-compat', 'OpenAI 兼容'],
        ['backend', 'gemini-api', 'Gemini API'],
        ['backend', 'client-ls', 'Client LS'],
        ['backend', 'agy-cli', 'AGY CLI'],
    ]) {
        const sample = perf?.groups?.[axis]?.[key]?.stages?.inboundToTextMs;
        const ack = perf?.groups?.[axis]?.[key]?.stages?.endToEndMs;
        if (ack?.n)
            receipts.push(label + ' ' + ack.p50 + ' / ' + ack.p95 + '（' + ack.n + ' 条）');
        if (sample?.n)
            segments.push(label + ' ' + sample.p50 + ' / ' + sample.p95 + '（' + sample.n + ' 条）');
    }
    setChip('ovFirstText', segments.length
        ? '收到消息至模型首段文字 P50 / P95（ms） · ' + segments.join(' · ')
        : '等待记录模型首段文字时间。');
    setChip('ovFirstReceipt', receipts.length
        ? '收到消息至首泡确认 P50 / P95（ms） · ' + receipts.join(' · ')
        : '等待首条消息发送确认。');
    setChip('ovChainCounts', [
        ['回合', perf?.n],
        ['失败', c.failed],
        ['缺回执', c.missingReceipt],
        ['静默', c.silent],
        ['预热复用', c.prewarmReused],
        ['查询向量命中', c.embedCacheHit],
        ['合并请求', c.embedJoined],
        ['记忆向量复用条数', c.vectorHits],
        ['记忆向量读取条数', c.vectorReads],
        ['跳过向量', c.embedSkipped],
        ['召回超时', c.recallDeadline],
        ['图片超时', c.imageDeadline],
    ]
        .map(([label, n]) => label + ' ' + (n || 0))
        .join(' · '));
}
function renderChainDetails(rows, perf, setChip) {
    const labels = {
        inboundToTextMs: '收消息至模型首段文字',
        endToEndMs: '收消息至首泡确认',
        intakeMs: '收消息至调度',
        wakeWaitMs: '调度至唤醒（含重试）',
        retryWaitMs: '重试等待',
        prepareMs: '唤醒至入队',
        sessionInitMs: '会话初始化',
        recallMs: '记忆召回（含预热）',
        imageMs: '图片准备（含预热）',
        inputWaitMs: '现场等待输入',
        promptBuildMs: '组装提示',
        enqueueMs: '提示完成至入队',
        queueTotalMs: '入队至获得槽位（含预建等待）',
        sessionQueueMs: '会话排队',
        lookupMs: '宿主代查',
        continuationQueueMs: '代查续答排队',
        standbyWaitMs: '等待会话预建（未占槽）',
        slotWaitMs: '等待空闲槽位',
        backendSelectMs: '选择后端',
        dispatchPrepMs: '提交准备',
        submitAckMs: '提交确认',
        requestToTextMs: '请求至首段文本',
        textToReadyMs: '文本至首泡就绪',
        textToAckMs: '首段文本至首泡确认',
        sendQueueMs: '首泡就绪至发送',
        readyToAckMs: '首泡就绪至确认',
        transportMs: '发送至确认',
        modelMs: '模型整轮',
        archiveMs: '归档',
        releaseLagMs: '完成至释放',
        slotHeldMs: '槽位占用',
    };
    const cacheTarget = document.getElementById('ovCacheLatency');
    const cacheRows = [];
    if (overviewDataChanged(cacheTarget, perf?.cacheLatency))
        for (const [gap, interval] of [
            ['short', '不足 5 分钟'],
            ['long', '至少 5 分钟'],
        ]) {
            for (const [kind, label] of [
                ['hit', '有命中'],
                ['miss', '零命中'],
                ['unknown', '未上报'],
            ]) {
                const data = perf?.cacheLatency?.[gap + '_' + kind];
                const fmt = (stage) => (stage ? stage.p50 + ' / ' + stage.p95 : '—');
                const tr = document.createElement('tr');
                for (const value of [
                    interval + ' · ' + label,
                    fmt(data?.requestToTextMs),
                    fmt(data?.endToEndMs),
                    data?.n ?? 0,
                ]) {
                    const td = document.createElement('td');
                    td.textContent = String(value);
                    if (!tr.firstChild)
                        td.style.textAlign = 'left';
                    tr.appendChild(td);
                }
                cacheRows.push(tr);
            }
        }
    if (cacheRows.length)
        cacheTarget.replaceChildren(...cacheRows);
    const slow = perf?.slow;
    const stageName = (key) => labels[key] ||
        {
            sendQueueMs: '发送前等待',
            beforeLookupMs: '首轮入队至代查',
            untracked: '未覆盖时段合计',
        }[key] ||
        '未分类';
    const causes = (slow?.causes || [])
        .slice(0, 3)
        .map((item) => stageName(item.stage) + ' ' + item.n + ' 条')
        .join(' · ');
    setChip('ovSlowSummary', slow
        ? '慢回复（首条确认 ≥ ' +
            slow.thresholdMs +
            ' ms）共 ' +
            slow.n +
            ' 条' +
            (causes ? ' · 最长阶段分布前三项：' + causes + '。以下按总耗时列出最慢的 5 条以内。' : '')
        : '慢回复 · 待采样');
    const ranking = document.getElementById('ovSlowRanking');
    if (overviewDataChanged(ranking, slow?.worst))
        ranking.replaceChildren(...(slow?.worst || []).map((item) => {
            const li = document.createElement('li');
            li.textContent = '共 ' + item.total + ' ms · ' + stageName(item.stage) + ' ' + item.ms + ' ms';
            return li;
        }));
    if (overviewDataChanged(rows, perf?.stages))
        rows.replaceChildren(...Object.entries(labels).map(([key, label]) => {
            const stage = perf?.stages?.[key];
            const tr = document.createElement('tr');
            for (const value of [label, stage?.p50 ?? '—', stage?.p95 ?? '—', stage?.n ?? 0]) {
                const td = document.createElement('td');
                td.textContent = String(value);
                if (value === label)
                    td.style.textAlign = 'left';
                tr.appendChild(td);
            }
            return tr;
        }));
}
let __ovClsEventsBound = false;
const runClsBench = async (refreshMcp) => {
    const drawer = document.getElementById('ovClientLsSpeedupDrawer');
    if (drawer && !drawer.open)
        drawer.open = true;
    const resEl = document.getElementById('ovClsBenchResult');
    const pingBtn = document.getElementById('btnOvClsPing');
    const mcpBtn = document.getElementById('btnOvClsRefreshMcp');
    if (pingBtn)
        pingBtn.disabled = true;
    if (mcpBtn)
        mcpBtn.disabled = true;
    if (resEl) {
        resEl.hidden = false;
        resEl.textContent = refreshMcp
            ? '正在通知 Antigravity LS 热刷极速精简 MCP 并探测延迟…'
            : '正在探测本机 Antigravity LS RPC 延迟与 MCP 工具挂载数…';
    }
    try {
        const out = await api('/api/system/client-ls-speedup/bench', 'POST', { refreshMcp });
        if (!out || (out.ok === false && !out.probe)) {
            throw new Error(out?.error || '测速接口未返回有效探测结果');
        }
        const p = out?.probe || {};
        if (out?.metrics)
            renderClientLsSpeedupPanel(out.metrics, __ovLastSocialV2Config);
        if (!p.connected) {
            const msg = '⚠️ ' + (out.hostStatus?.hint || '未探测到运行中的 Antigravity 客户端 LS 进程（请确认客户端已打开）。');
            if (resEl)
                resEl.textContent = msg;
            showConsoleToast(msg);
            return;
        }
        if (Number.isFinite(Number(p.rpcPingMs))) {
            const rpcEl = document.getElementById('ovClsRpcMs');
            if (rpcEl && (rpcEl.textContent === '—' || String(rpcEl.textContent || '').startsWith('RTT '))) {
                rpcEl.textContent = `RTT ${p.rpcPingMs}ms`;
            }
            const badgeEl = document.getElementById('ovClsBadge');
            if (badgeEl &&
                (badgeEl.textContent === '待采样' || String(badgeEl.textContent || '').startsWith('LS RTT '))) {
                badgeEl.textContent = `LS RTT ${p.rpcPingMs}ms`;
            }
        }
        const pingMs = p.rpcPingMs ?? '—';
        const toolCount = p.mcpToolCount ?? 0;
        const slimHint = p.slimActive
            ? ' [client_ls_slim 极速瘦身生效]'
            : p.mcpToolCount > 75
                ? ' [当前仍为旧全量工具，可点右侧热刷]'
                : '';
        const refHint = refreshMcp ? ` · 总耗时 ${p.durationMs ?? 0}ms` : '';
        if (resEl) {
            resEl.textContent = `✅ LS RPC RTT ${pingMs}ms · MCP ${p.mcpReady ? 'READY' : p.mcpStatus || '未就绪'} · OneBot 工具数 ${toolCount}${slimHint}${refHint}`;
        }
        if (refreshMcp) {
            showConsoleToast(p.refreshed ? `已热刷极速 MCP · RTT ${pingMs}ms` : 'LS 已响应，但热刷未确认');
        }
        else {
            showConsoleToast(`LS RPC 测速完成：RTT ${pingMs}ms · MCP 工具数 ${toolCount}`);
        }
    }
    catch (err) {
        const errText = err?.message || String(err);
        if (resEl)
            resEl.textContent = `❌ 测速失败：${errText}`;
        showConsoleToast(`LS RPC 测速失败：${errText}`);
    }
    finally {
        if (pingBtn)
            pingBtn.disabled = false;
        if (mcpBtn)
            mcpBtn.disabled = false;
    }
};
function ensureClientLsSpeedupEventsBound() {
    if (__ovClsEventsBound)
        return;
    __ovClsEventsBound = true;
    document.addEventListener('change', async (ev) => {
        const chk = ev.target?.closest?.('input[data-cls-fp]');
        if (!chk)
            return;
        const key = chk.getAttribute('data-cls-fp');
        if (!key)
            return;
        const nextVal = Boolean(chk.checked);
        chk.disabled = true;
        try {
            const res = await api('/api/socialV2/config', 'POST', {
                fastPath: { [key]: nextVal },
            });
            if (!res || res.ok === false) {
                throw new Error(res?.error || '保存提速开关失败');
            }
            const compact = key === 'simpleQuestionCompact';
            const fp = res.config?.fastPath;
            if (compact && fp?.simpleQuestionCompact !== nextVal) {
                throw new Error('当前后端未确认 QQ 简单问句设置');
            }
            if (res?.config) {
                __ovLastSocialV2Config = res.config;
                renderClientLsSpeedupPanel(lastKnownStatus?.observability?.clientLsSpeedup || null, __ovLastSocialV2Config);
            }
            if (key === 'directAtTurbo' && nextVal && res?.config?.fastPath?.directAtTurbo !== true) {
                throw new Error('当前后端未确认开启群聊直接 @ 加速');
            }
            const label = compact
                ? 'QQ 简单问句精简上下文'
                : key === 'directAtTurbo'
                    ? '群聊直接 @ 加速'
                    : `免 CLI 提速项：${key}`;
            if (compact && nextVal && (fp.enabled === false || fp.promptDiet === false)) {
                showConsoleToast('已保存，暂未生效。请开启极速链路和同会话增量瘦身。');
            }
            else {
                showConsoleToast(`已${nextVal ? '开启' : '关闭'}${label}`);
            }
        }
        catch (err) {
            chk.checked = !nextVal;
            showConsoleToast(`保存失败：${err?.message || err}`);
        }
        finally {
            chk.disabled = false;
        }
    });
    document.addEventListener('click', (ev) => {
        if (ev.target?.closest?.('#btnOvClsPing')) {
            ev.preventDefault();
            runClsBench(false);
        }
        else if (ev.target?.closest?.('#btnOvClsRefreshMcp')) {
            ev.preventDefault();
            runClsBench(true);
        }
        else if (ev.target?.closest?.('#btnOvClsCleanupArchived')) {
            ev.preventDefault();
            runClsCleanupArchived();
        }
    });
}
ensureClientLsSpeedupEventsBound();
function renderFfmpegCapabilityStatus(ff) {
    if (!ff || typeof ff !== 'object')
        return;
    const available = Boolean(ff.available);
    const statEl = document.getElementById('ovStatFfmpeg');
    const chipEl = document.getElementById('ovStatFfmpegChip');
    const ovNoticeEl = document.getElementById('ovFfmpegNotice');
    const stickerNoticeEl = document.getElementById('stickerFfmpegNotice');
    if (statEl) {
        statEl.textContent = available ? '多帧网格' : '首帧降级';
        statEl.className = available ? 'ok' : '';
    }
    if (chipEl) {
        chipEl.hidden = available;
        chipEl.title = available
            ? `FFmpeg 已就绪（${ff.path || 'PATH'}）：QQ 动态 GIF 自动抽帧拼成多帧网格识别`
            : '未检测到本机 ffmpeg：QQ 动态 GIF 已自动启用内置首帧 PNG 解码兜底；安装 ffmpeg 加入 PATH（或在 config.json 配置 socialV2.voice.ffmpegPath）可开启多帧网格识别与语音音量调节';
    }
    const missingHtml = '💡 <strong>未检测到 FFmpeg</strong>：QQ 动态 GIF 已自动启用<strong>内置首帧 PNG 识别兜底</strong>（不会报错拒发）；如需开启 GIF 多帧网格拼图识别、动图体积压缩与语音音量处理，请安装 <code>ffmpeg</code> 加入系统 <code>PATH</code> 或在 <code>config.json</code> 配置 <code>socialV2.voice.ffmpegPath</code>。';
    if (ovNoticeEl) {
        ovNoticeEl.hidden = available;
        if (!available)
            ovNoticeEl.innerHTML = missingHtml;
    }
    if (stickerNoticeEl) {
        stickerNoticeEl.hidden = false;
        stickerNoticeEl.innerHTML = available
            ? `✅ <strong>FFmpeg 动图引擎已就绪</strong>${ff.path ? `（<code>${esc(ff.path)}</code>）` : ''}：支持 QQ 动态 GIF 自动抽帧拼成多帧网格供猫猫识别，并支持表情动图压缩。`
            : missingHtml;
    }
}
let __ovLivePreviewInFlight = false;
let __lastOvLivePreviewHtml = '';
let __ovExtrasFetchAt = 0;
let __ovExtrasInFlight = false;
let __ovLastSocialV2Config = null;
let __ovLastSocialV2Slang = null;
let __ovLastWakeHourly = null;
let __ovLastDouyinStatus = null;
let __ovLastNcmStatus = null;
let __ovLastMemOverview = null;
let __ovSelectedPresetId = '';
const OV_PRESET_LABELS = Object.freeze({
    eco: '极简省流',
    balanced: '日常均衡',
    lively: '活跃群聊',
    full: '完整模式',
    custom: '自定义配置',
});
function syncOverviewPresetFromV2(activeId) {
    const id = String(activeId ?? '').trim();
    __ovSelectedPresetId = OV_PRESET_LABELS[id] ? id : '';
    __ovExtrasFetchAt = 0;
    const nameEl = document.getElementById('ovPresetName');
    if (!nameEl)
        return;
    if (__ovSelectedPresetId) {
        nameEl.textContent = OV_PRESET_LABELS[__ovSelectedPresetId];
    }
    else if (id.startsWith('custom:')) {
        const targetId = id.slice(7);
        const list = typeof v2CustomPresetsCache !== 'undefined' && Array.isArray(v2CustomPresetsCache)
            ? v2CustomPresetsCache
            : [];
        const found = list.find((p) => p && p.id === targetId);
        nameEl.textContent = found?.name || '自定义预设';
    }
    else if (id === '') {
        nameEl.textContent = '手动微调';
    }
}
function matchesOvCustomPreset(c, customPreset) {
    if (!c || !customPreset || typeof customPreset !== 'object' || !customPreset.socialV2)
        return false;
    const w = c.wake || {};
    const pa = c.proactive || {};
    const stk = c.sticker || {};
    const cpV2 = customPreset.socialV2 || {};
    const cpW = cpV2.wake || {};
    const cpPa = cpV2.proactive || {};
    const cpStk = cpV2.sticker || {};
    if (Math.abs(Number(w.recommendedProbability ?? 0.05) - Number(cpW.recommendedProbability ?? 0.05)) > 0.001)
        return false;
    if (Number(w.maxWakePerHour ?? 12) !== Number(cpW.maxWakePerHour ?? 12))
        return false;
    if ((w.preSleepWaitEnabled === true) !== (cpW.preSleepWaitEnabled === true))
        return false;
    if ((pa.enabled === true) !== (cpPa.enabled === true))
        return false;
    if ((pa.ownerPrivateEnabled === true) !== (cpPa.ownerPrivateEnabled === true))
        return false;
    if (Math.abs(Number(stk.sendProbability ?? 1) - Number(cpStk.sendProbability ?? 1)) > 0.001)
        return false;
    if ((w.participationHintEnabled !== false) !== (cpW.participationHintEnabled !== false))
        return false;
    if ((w.proactiveHintEnabled !== false) !== (cpW.proactiveHintEnabled !== false))
        return false;
    return true;
}
function detectOverviewPresetLabel(c) {
    if (c && typeof c === 'object') {
        if (c.activePreset === '') {
            __ovSelectedPresetId = '';
            return '手动微调';
        }
        const saved = String(c.activePreset || '').trim();
        if (saved.startsWith('custom:')) {
            const targetId = saved.slice(7);
            const list = Array.isArray(c.customPresets) ? c.customPresets : [];
            const found = list.find((p) => p && p.id === targetId);
            if (found) {
                __ovSelectedPresetId = '';
                return found.name || '自定义预设';
            }
        }
        const explicitValid = ['eco', 'balanced', 'lively', 'full'].includes(saved) || (saved === 'custom' && Boolean(c.customPreset));
        if (explicitValid && OV_PRESET_LABELS[saved]) {
            __ovSelectedPresetId = saved;
            return OV_PRESET_LABELS[saved];
        }
        if (Array.isArray(c.customPresets) && c.customPresets.length > 0) {
            const hitNamed = c.customPresets.find((p) => matchesOvCustomPreset(c, p));
            if (hitNamed)
                return hitNamed.name || '自定义预设';
        }
    }
    if (__ovSelectedPresetId && OV_PRESET_LABELS[__ovSelectedPresetId]) {
        return OV_PRESET_LABELS[__ovSelectedPresetId];
    }
    if (!c || typeof c !== 'object')
        return '默认配置';
    if (matchesOvCustomPreset(c, c.customPreset))
        return c.customPreset?.name || '自定义配置';
    const w = c.wake || {};
    const pa = c.proactive || {};
    const curProb = Number(w.recommendedProbability ?? 0.05);
    if (curProb <= 0.001)
        return '极简省流';
    if (w.preSleepWaitEnabled === true || (pa.enabled === true && curProb >= 0.075))
        return '完整模式';
    if (pa.enabled === true || curProb >= 0.045)
        return '活跃群聊';
    return '日常均衡';
}
function renderOverviewPresetTile(cfg, paused, extra = {}) {
    renderOverviewPresetDetails(cfg, paused, extra);
}
const overviewSpeechControl = {
    id: 'ovCapToggleTts',
    label: '语音合成',
    syncEl: 'v2TtsEnabled',
    makeBody: (on) => on
        ? { voice: { enabled: true, tts: { enabled: true } }, tools: { sendVoice: true }, activePreset: '' }
        : { voice: { tts: { enabled: false } }, activePreset: '' },
};
if (typeof bindOverviewCapabilitiesToggles === "function")
    bindOverviewCapabilitiesToggles(overviewSpeechControl);
async function refreshOverviewExtras(status, { force = false } = {}) {
    const hasTiles = document.getElementById('ovPresetTile') ||
        document.getElementById('ovChannelsTile') ||
        document.getElementById('ovMemoryTile') ||
        document.getElementById('ovCapabilitiesGrid');
    if (!hasTiles)
        return;
    return updateOverviewCards(status, { force });
}
function formatOvLiveClock(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0)
        return '—';
    try {
        return new Date(n).toLocaleTimeString('zh-CN', { hour12: false });
    }
    catch {
        return '—';
    }
}
function summarizeOvLiveSessionName(key, sessionNames) {
    const k = String(key || '').trim();
    if (k === 'slang:learner')
        return '黑话学习';
    const mapped = sessionNames && typeof sessionNames === 'object' ? sessionNames[k] : '';
    if (mapped)
        return String(mapped);
    return (k || '未知会话').replace(/^(qq|wechat):(group|private):/, '');
}
function cleanOvLiveSnippet(raw, maxLen = 140) {
    let text = String(raw ?? '');
    if (!text)
        return '';
    // 1) 移除完整或未闭合思考块与内部猫猫协议标签（<cat-reply> / <cat-silent> / || 分段符等）
    text = text
        .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
        .replace(/<think>[\s\S]*$/gi, ' ')
        .replace(/<cat-(?:silent|meta|thought|debug)(?:\s[^>]*)?>[\s\S]*?<\/cat-(?:silent|meta|thought|debug)>/gi, ' ')
        .replace(/<\/?cat-[a-z0-9_-]+(?:\s[^>]*)?>/gi, ' ')
        .replace(/<cat-[a-z0-9_-]+(?:\s[^>]*)?$/gi, ' ')
        .replace(/\s*\|\|\s*/g, ' ');
    // 2) CQ 码转可读标识
    text = text
        .replace(/\[CQ:image(?:,[^\]]*)?\]/gi, '[图片]')
        .replace(/\[CQ:(?:m?face|bface|sface)(?:,[^\]]*)?\]/gi, '[表情]')
        .replace(/\[CQ:record(?:,[^\]]*)?\]/gi, '[语音]')
        .replace(/\[CQ:video(?:,[^\]]*)?\]/gi, '[视频]')
        .replace(/\[CQ:at(?:,[^\]]*)?\]/gi, '@某人')
        .replace(/\[CQ:[^\]]*\]/gi, '');
    // 3) 清理完整/残缺 JSON 碎片（如 slice 截断后的 eid": "13"),,,,]）、函数尾括号与字面转义换行
    for (let i = 0; i < 3; i += 1) {
        const next = text.replace(/\{[^{}]*"[^"]+"\s*:[^{}]*\}/g, ' ');
        if (next === text)
            break;
        text = next;
    }
    text = text
        .replace(/[a-zA-Z0-9_]+"\s*:\s*(?:"[^"]*"|true|false|null|\d+|\[|\{)?[)\]\},\s]*/g, ' ')
        .replace(/"[^"\r\n]{1,40}"\s*:\s*(?:"[^"\r\n]*"|true|false|null|\d+)?[)\]\},\s]*/g, ' ')
        .replace(/\\[nrt]/g, ' ');
    // 4) 清理 Markdown 标记
    text = text
        .replace(/```[a-zA-Z0-9_-]*/g, ' ')
        .replace(/[`*_~]+/g, '')
        .replace(/^[ \t]*[#>]+/gm, ' ');
    // 5) 压缩空白；若只剩标点、括号或 JSON 残渣则清空
    text = text.replace(/\s+/g, ' ').trim();
    if (!text)
        return '';
    if (/^[\s,\[\]{}()"':;.\-_/\\]+$/.test(text) || /[,\]\)}]{3,}/.test(text))
        return '';
    const stripped = text.replace(/[\s,\[\]{}()"':;.\-_/\\0-9a-zA-Z]+/g, '');
    if (!stripped && (/":/.test(text) || /[\]\)}]+\s*$/.test(text)))
        return '';
    const chars = Array.from(text);
    if (chars.length <= maxLen)
        return text;
    return `${chars.slice(0, maxLen).join('').trim()}…`;
}
function extractOvToolReplyText(args) {
    let obj = args;
    if (typeof obj === 'string') {
        try {
            obj = JSON.parse(obj);
        }
        catch {
            return '';
        }
    }
    if (!obj || typeof obj !== 'object')
        return '';
    if (typeof obj.text === 'string' && obj.text.trim())
        return cleanOvLiveSnippet(obj.text);
    if (typeof obj.message === 'string' && obj.message.trim())
        return cleanOvLiveSnippet(obj.message);
    if (Array.isArray(obj.messages) && obj.messages.length) {
        const first = obj.messages.find((m) => typeof m === 'string' && m.trim());
        if (first)
            return cleanOvLiveSnippet(first);
    }
    if (typeof obj.content === 'string' && obj.content.trim())
        return cleanOvLiveSnippet(obj.content);
    return '';
}
function isOvDivingReceipt(text) {
    if (!text)
        return true;
    return /^(?:已标记已读|标记已读|已进入?潜水|选择潜水|继续潜水|保持潜水|保持沉默|不回复|本轮潜水|潜水|silent|ok|done)[。！!.\s]*$/i.test(text);
}
async function refreshOverviewLivePreview() {
    const box = document.getElementById('overviewLivePreviewList');
    if (!box || document.hidden || currentConsolePage !== 'overview' || __ovLivePreviewInFlight)
        return;
    return updateOverviewPreview(box);
}
if (typeof window !== 'undefined' && window.HakimiViews && typeof window.HakimiViews.register === 'function') {
    try {
        window.HakimiViews.register('overviewDashboard', {
            renderObservabilityCard,
            renderConcurrencyPanel,
            renderClientLsSpeedupPanel,
            renderFfmpegCapabilityStatus,
            renderOverviewPresetTile,
            renderOverviewCapabilitiesCard,
            renderOverviewMemoryTile,
            renderOverviewChannelsTile,
            refreshOverviewExtras,
            refreshOverviewLivePreview,
        });
    }
    catch {
        globalThis.noteFallback?.('overview-dashboard:fallback:register');
    }
}
