'use strict';
/* 控制台巡检历史。所有动态文字只作为文本节点插入，详情按轮次加载。 */
{
    const byId = (id) => document.getElementById('qzHistory' + id);
    if (byId('')) {
        const root = '/api/qzone/browse-history';
        const list = byId('Runs'), detail = byId('Detail'), clear = byId('Clear');
        const cached = new Map();
        let runs = [], selectedId = '', jsonView = false, version = 0, choice = 0, clearing = false;
        const { el, disclosure, dateText, badge, imageGrid, status } = (function createHistoryElements() {
            function el(tag, cls, text) {
                const node = document.createElement(tag);
                if (cls)
                    node.className = cls;
                if (text != null)
                    node.textContent = String(text);
                return node;
            }
            function status(message, error = false) {
                byId('Status').textContent = message;
                byId('Status').classList.toggle('qbh-bad', Boolean(error));
            }
            function dateText(ts) {
                if (!ts)
                    return '';
                const date = new Date(ts < 1e12 ? ts * 1000 : ts);
                if (!Number.isFinite(date.getTime()))
                    return '';
                return date.toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    hour12: false,
                });
            }
            function badge(text, kind = '') {
                return el('span', 'qbh-badge ' + kind, text);
            }
            function disclosure(label, text) {
                const box = el('details');
                box.append(el('summary', '', label), el('pre', '', text));
                return box;
            }
            function imageGrid(item, index) {
                const runId = selectedId;
                const size = Math.min(9, item.imageIds?.length || 0);
                const count = Math.max(item.imageCount || 0, item.imageUrls?.length || 0, size);
                const box = el('div', 'qbh-media');
                const fallback = el('span', 'qbh-muted', `🖼️ 配图 ${count} 张`);
                if (!size)
                    return fallback;
                const load = el('button', 'small', `查看配图（${count} 张）`);
                load.type = 'button';
                box.append(load);
                load.addEventListener('click', async () => {
                    load.disabled = true;
                    load.textContent = '正在加载配图…';
                    const grid = el('div', 'qbh-photos');
                    fallback.hidden = count === size;
                    box.append(grid, fallback);
                    for (let i = 0; i < size; i++) {
                        if (!box.isConnected || clearing)
                            return;
                        try {
                            const result = await api((root +
                                '/image?runId=' +
                                encodeURIComponent(runId) +
                                '&item=' +
                                index +
                                '&imageId=' +
                                encodeURIComponent(item.imageIds[i])));
                            if (!box.isConnected || clearing)
                                return;
                            if (!result?.ok ||
                                !result.image ||
                                !/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+=*$/i.test(result.image)) {
                                fallback.hidden = false;
                                continue;
                            }
                            const image = el('img');
                            image.alt = `动态配图 ${i + 1}`;
                            image.referrerPolicy = 'no-referrer';
                            image.loading = 'lazy';
                            image.decoding = 'async';
                            image.addEventListener('error', () => {
                                image.remove();
                                fallback.hidden = false;
                            }, { once: true });
                            image.src = result.image;
                            grid.append(image);
                        }
                        catch {
                            fallback.hidden = false;
                        }
                    }
                    load.remove();
                }, { once: true });
                return box;
            }
            return { el, disclosure, dateText, badge, imageGrid, status };
        })();
        const { show } = (function createRunDetails() {
            function renderTrace(item, isReply) {
                const llm = item.llm || {};
                const trace = el('div', 'qbh-trace');
                const meta = el('div', 'qbh-line');
                meta.append(el('strong', '', '💭 思考历程'));
                if (!isReply) {
                    const roll = item.commentRoll == null ? '本轮仅点赞' : item.allowCommentRoll ? '评论概率命中' : '评论概率未命中';
                    meta.append(el('span', 'qbh-muted', roll));
                }
                if (llm.model)
                    meta.append(el('span', 'qbh-muted', llm.model));
                if (llm.status === 'ok' || llm.status === 'error')
                    meta.append(el('span', 'qbh-muted', `${llm.latencyMs} ms`));
                trace.append(meta);
                const decision = { comment: '建议评论', like: '建议点赞', skip: '建议跳过', reply: '建议回复' }[llm.decision];
                const reason = decision
                    ? [decision, llm.reason].filter(Boolean).join(' · ')
                    : {
                        disabled: '未启用辅助模型',
                        unavailable: '辅助通道不可用',
                        not_run: '未进行判定',
                    }[llm.status];
                if (reason)
                    trace.append(el('p', '', reason));
                if (item.fallbackLike)
                    trace.append(el('p', 'qbh-muted', '按降级策略仅尝试点赞'));
                if (llm.error)
                    trace.append(el('p', 'qbh-error', '模型判定失败 · ' + llm.error));
                for (const action of item.actions || []) {
                    if (!action.ok) {
                        const name = { like: '点赞', comment: '评论', reply_comment: '回复' }[action.type] || '互动';
                        trace.append(el('p', 'qbh-error', name + ' · ' + (action.error || '未成功')));
                    }
                }
                const sent = item.actions?.find((a) => a.ok && a.type !== 'like');
                if (sent)
                    trace.append(el('p', 'qbh-quote', (isReply ? '她的回复：' : '她的评论：') + sent.content));
                else if (llm.comment)
                    trace.append(el('p', 'qbh-muted', '模型草稿：' + llm.comment));
                if (item.savedSighting)
                    trace.append(el('p', 'qbh-memory', '记住见闻：' + item.savedSighting));
                else if (llm.sighting)
                    trace.append(el('p', 'qbh-muted', '提炼见闻（未写入）：' + llm.sighting));
                if (item.outcome)
                    trace.append(el('p', 'qbh-muted', item.outcome));
                if (llm.reasoning || llm.rawOutput) {
                    const output = [
                        llm.reasoning && '模型思考链\n' + llm.reasoning,
                        llm.rawOutput && '模型原始输出\n' + llm.rawOutput,
                    ];
                    trace.append(disclosure('展开模型思考链 / 原始输出', output.filter(Boolean).join('\n\n')));
                }
                trace.append(disclosure('查看本条原始信息流 JSON', JSON.stringify(item.rawFeed, null, 2)));
                return trace;
            }
            function renderCard(item, isReply = false, index) {
                const card = el('article', 'qbh-card');
                const head = el('div', 'qbh-card-head');
                const author = el('div', 'qbh-author');
                const name = item.nickname || item.uin || '好友';
                const time = item.createTimeText || dateText(item.createdTime);
                author.append(el('strong', '', name), el('div', 'qbh-muted', [isReply && '楼中楼', time].filter(Boolean).join(' · ')));
                head.append(el('span', 'qbh-avatar', Array.from(name)[0]), author);
                const badges = el('div', 'qbh-badges');
                if (item.alreadyLiked)
                    badges.append(badge('此前已赞'));
                for (const action of item.actions || []) {
                    const name = { like: '点赞', comment: '评论', reply_comment: '回复' }[action.type];
                    if (action.ok)
                        badges.append(badge({ like: '已赞', comment: '已评', reply_comment: '已回复' }[action.type], 'is-good'));
                    else
                        badges.append(badge(name + (action.uncertain ? '待确认' : '失败'), 'is-error'));
                }
                if (item.llm?.status === 'error')
                    badges.append(badge('模型失败', 'is-error'));
                if (item.llm?.decision === 'skip')
                    badges.append(badge('跳过'));
                if (!badges.childElementCount)
                    badges.append(badge(item.seen ? '已浏览' : '未互动'));
                head.append(badges);
                card.append(head);
                if (item.content)
                    card.append(el('p', 'qbh-text', item.content));
                if (!isReply && (item.imageCount || item.imageUrls?.length))
                    card.append(imageGrid(item, index));
                card.append(renderTrace(item, isReply));
                return card;
            }
            function show(run) {
                const frag = document.createDocumentFragment();
                if (run.error)
                    frag.append(el('p', 'qbh-error', run.error));
                if (run.paused)
                    frag.append(el('p', 'qbh-error', '本轮触发风控，巡检已暂停。'));
                if (jsonView) {
                    const data = {
                        runId: run.runId,
                        feeds: run.items.map((item) => item.rawFeed),
                        commentReplies: run.commentReplies.map((item) => item.rawFeed),
                    };
                    frag.append(el('pre', 'qbh-json', JSON.stringify(data, null, 2)));
                }
                else {
                    for (const [index, item] of run.items.entries())
                        frag.append(renderCard(item, false, index));
                    if (run.commentReplies.length) {
                        frag.append(el('strong', 'qbh-replies', '楼中楼回复'));
                        for (const item of run.commentReplies)
                            frag.append(renderCard(item, true));
                    }
                }
                detail.replaceChildren(frag);
                detail.scrollTop = 0;
            }
            return { show };
        })();
        const { selectRun, refresh, renderList } = (function createRunList() {
            async function selectRun(id) {
                const current = version;
                const selected = runs.find((run) => run.runId === id);
                if (!selected)
                    return;
                selectedId = id;
                for (const b of Array.from(list.children))
                    b.setAttribute('aria-pressed', String(b.dataset.runId === id));
                const s = selected.summary;
                const strategy = selected.strategy === 'like_only' ? '仅点赞' : `评论概率 ${Math.round(selected.commentProbability * 100)}%`;
                byId('Heading').textContent =
                    `获取 ${s.fetched} · 浏览 ${s.inspected} · 回复 ${s.repliedComments} · ${strategy}`;
                if (!cached.has(id)) {
                    detail.replaceChildren(el('div', 'qbh-empty', '正在加载本轮动态…'));
                    cached.set(id, api((root + '/detail?runId=' + encodeURIComponent(id))));
                }
                const request = cached.get(id);
                try {
                    const result = await request;
                    if (current !== version || selectedId !== id || cached.get(id) !== request)
                        return;
                    if (!result?.ok || result.run?.runId !== id)
                        throw new Error('invalid history');
                    show(result.run);
                }
                catch {
                    if (cached.get(id) !== request)
                        return;
                    cached.delete(id);
                    if (current === version && selectedId === id) {
                        detail.replaceChildren(el('div', 'qbh-empty', '这轮记录暂时无法读取，请刷新记录。'));
                    }
                }
            }
            function renderList() {
                const empty = !runs.length;
                byId('Layout').hidden = empty;
                byId('Empty').hidden = !empty;
                byId('Count').textContent = String(runs.length);
                clear.disabled = empty || clearing;
                list.replaceChildren();
                if (empty) {
                    selectedId = '';
                    detail.replaceChildren();
                    cached.clear();
                    return;
                }
                for (const run of runs) {
                    const row = el('button', 'qbh-run');
                    row.type = 'button';
                    row.dataset.runId = run.runId;
                    const top = el('div', 'qbh-line');
                    top.append(el('strong', '', dateText(run.ts)), badge(run.trigger === 'manual' ? '手动' : '自动'));
                    const model = el('span', 'qbh-model', run.model || '未调用模型');
                    model.title = model.textContent;
                    const s = run.summary;
                    const stats = el('span', 'qbh-stats', `看 ${s.inspected} · 赞 ${s.liked} · 评 ${s.commented} · 跳 ${s.skipped} · `);
                    stats.append(el('span', s.errors ? 'qbh-bad' : '', '错 ' + s.errors));
                    row.append(top, model, stats);
                    row.addEventListener('click', () => {
                        choice++;
                        void selectRun(run.runId);
                    });
                    list.append(row);
                }
            }
            async function refresh(preferred, requestId) {
                if (clearing)
                    return;
                const current = ++version;
                const initialChoice = choice;
                try {
                    // 代理断开后只跟踪本次请求的回执，不能用全局运行状态或列表顺序认领另一轮。
                    const query = requestId ? '&requestId=' + encodeURIComponent(requestId) : '';
                    const read = () => api((root + '?limit=30&includeRaw=0&summaryOnly=1' + query));
                    let result = await read();
                    for (let i = 0; requestId && result?.receipt?.running && i < 120; i++) {
                        if (version !== current)
                            return;
                        status('本次巡检仍在进行，正在等待结果…');
                        await new Promise((resolve) => setTimeout(resolve, 3000));
                        if (version !== current)
                            return;
                        result = await read();
                    }
                    if (version !== current)
                        return;
                    if (!result?.ok || !Array.isArray(result.runs))
                        throw new Error('invalid history');
                    runs = result.runs;
                    cached.clear();
                    renderList();
                    const target = requestId ? result.receipt?.historyRunId : preferred;
                    const keep = choice !== initialChoice && runs.some((run) => run.runId === selectedId);
                    const missing = (requestId || preferred) && !runs.some((run) => run.runId === target);
                    if (missing)
                        status(requestId ? '本次结果未确认，请稍后查看历史。' : '本次记录已清空或过期。', true);
                    else if (requestId)
                        status('已找到本次试刷记录。');
                    if (missing && !keep) {
                        selectedId = '';
                        byId('Heading').textContent = '本轮动态';
                        detail.replaceChildren(el('div', 'qbh-empty', '请选择要查看的轮次。'));
                        return;
                    }
                    if (runs.length)
                        await selectRun(keep ? selectedId : target || runs[0].runId);
                    return !missing && version === current && target;
                }
                catch {
                    if (version !== current)
                        return;
                    runs = [];
                    renderList();
                    byId('Empty').hidden = true;
                    status(requestId ? '本次结果未确认，请稍后查看历史。' : '无法读取浏览历史，请稍后刷新。', true);
                }
            }
            return { selectRun, refresh, renderList };
        })();
        for (const [mode, json] of [
            ['Cards', false],
            ['Json', true],
        ]) {
            byId(mode).addEventListener('click', () => {
                if (jsonView === json)
                    return;
                jsonView = json;
                byId('Cards').setAttribute('aria-pressed', String(!json));
                byId('Json').setAttribute('aria-pressed', String(json));
                void selectRun(selectedId);
            });
        }
        byId('Refresh').addEventListener('click', () => {
            status('');
            void refresh();
        });
        clear.addEventListener('click', async () => {
            if (clearing || !(await uiConfirm('清空全部刷空间历史？已读状态、互动账本和共享记忆将保留。')))
                return;
            clearing = clear.disabled = true;
            version++;
            try {
                const result = await api((root + '/clear'), 'POST', {});
                if (!result?.ok)
                    throw new Error('clear failed');
                runs = [];
                renderList();
                status('已清空浏览历史。');
            }
            catch {
                status('清空结果未确认，请刷新记录。', true);
                // 清空前的详情请求已被作废，重新确认远端是否仍保留所选记录。
                cached.clear();
                void selectRun(selectedId);
            }
            finally {
                clearing = false;
                clear.disabled = !runs.length;
            }
        });
        window.qzoneBrowseHistoryPanel = { refresh, status };
    }
}
