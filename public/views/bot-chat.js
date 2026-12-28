const botPages = new Map();
function leaveChatBotSettings(key) {
    const state = botPages.get(key);
    if (!state)
        return;
    state.poll.stop();
    state.panel.request = null;
    botPages.delete(key);
}
async function loadChatBotSettings(key) {
    const styles = document.getElementById('botChatStyles');
    if (styles) {
        document.head.append(styles.content.cloneNode(true));
        styles.remove();
    }
    leaveChatBotSettings(key);
    const root = document.getElementById('section-' + key + '-bot');
    const fields = root.querySelector('fieldset');
    const refresh = root.querySelector('[data-refresh]');
    const result = root.querySelector('[data-result]');
    const status = root.querySelector('[data-status]');
    if (!root.querySelector('[data-chat]')) {
        fields.insertAdjacentHTML('afterbegin', '<label class="setting-row">绑定 QQ 主人（该私聊可读取主人共享记忆并联动哈基米之心，仅填本人平台 ID）<input name="ownerUser" placeholder="默认不绑定"></label>');
        fields.insertAdjacentHTML('afterbegin', '<label class="setting-row">语音识别（发送给 ASR）<input name="voice" type="checkbox"></label><label class="setting-row">语音来信优先用 TTS 回复<input name="speak" type="checkbox"></label>');
        fields.insertAdjacentHTML('afterbegin', '<label class="setting-row">本地保存最近 100 轮文字及预判（不含思考，关闭并保存后删除）<input name="persist" type="checkbox"></label>');
        fields.insertAdjacentHTML('afterbegin', '<label class="setting-row">群聊回复时引用原消息<input name="quote" type="checkbox"></label>');
        fields.insertAdjacentHTML('afterbegin', '<label class="setting-row">图片识别（首张受支持的图片会发送给主模型）<input name="images" type="checkbox"></label>');
        fields.insertAdjacentHTML('afterbegin', '<label class="setting-row">小模型预判（仅观察，会将消息和上下文发给已配置的小模型）<input name="preview" type="checkbox"></label>');
        root.insertAdjacentHTML('beforeend', '<div data-chat></div>');
    }
    const state = { panel: root.querySelector('[data-chat]') };
    botPages.set(key, state);
    const active = () => botPages.get(key) === state;
    const inputs = Array.from(fields.querySelectorAll('input'));
    async function run(action) {
        if (refresh.disabled)
            return;
        refresh.disabled = fields.disabled = true;
        result.textContent = '请求中…';
        const payload = Object.fromEntries(inputs.map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value]));
        try {
            const url = `/api/generic/admin/${key}`;
            const r = action === 'read'
                ? await api(url)
                : await api((url + (action === 'test' ? '/test' : '')), 'POST', payload);
            if (!r?.ok)
                throw Error(r?.error || '请求失败');
            if (!active() && action === 'read')
                return;
            if (action === 'test') {
                result.textContent = '认证成功 · ' + r.username + '（未保存）';
                return;
            }
            status.textContent = r.status;
            if (!root.dataset.loaded || action === 'save') {
                for (const i of inputs) {
                    if (i.type === 'checkbox')
                        i.checked = !!r.config[i.name];
                    else
                        i.value = String(r.config[i.name] || '');
                    if (i.name === 'token')
                        i.placeholder = r.config.hasToken ? '已保存，留空保持不变' : '输入 Token';
                }
                root.dataset.loaded = '1';
            }
            result.textContent = action === 'save' ? '已保存，可刷新查看连接状态' : '';
            if (active())
                await renderBotHistory(state.panel, url);
        }
        catch (e) {
            result.textContent = e.message;
        }
        finally {
            refresh.disabled = false;
            fields.disabled = !root.dataset.loaded;
            if (!active())
                botPages.get(key)?.resume();
        }
    }
    refresh.onclick = () => run('read');
    root.querySelector('[data-test]').onclick = () => run('test');
    root.querySelector('[data-save]').onclick = () => run('save');
    state.resume = () => run('read');
    state.poll = window.HakimiPollScheduler.register('bot-history-' + key, async () => {
        if (!active())
            return;
        if (document.hidden || refresh.disabled || !root.dataset.loaded || !root.getClientRects().length)
            return;
        const panel = root.querySelector('[data-chat]');
        if (!panel.getClientRects().length ||
            panel.querySelector('.bc-pop,details[open],input:focus') ||
            panel.querySelector('input')?.value)
            return;
        const log = panel.querySelector('.bc-log');
        if (log && log.scrollHeight - log.scrollTop - log.clientHeight > 20)
            return;
        try {
            await renderBotHistory(panel, `/api/generic/admin/${key}`, true);
        }
        catch {
            globalThis.noteFallback?.('bot-chat:fallback:loadChatBotSettings.renderBotHistory');
        }
    }, { intervalMs: 5000, pages: [key] });
    await run('read');
}
async function renderBotHistory(panel, url, auto = false) {
    const request = (panel.request = {});
    const endpoint = `${url}/history`;
    const data = await api(endpoint);
    if (panel.request !== request ||
        (auto && (panel.querySelector('.bc-pop,details[open],input:focus') || panel.querySelector('input')?.value)))
        return;
    if (!data?.ok)
        throw Error('会话读取失败');
    const signature = JSON.stringify([data.rows, data.rates]);
    if (auto) {
        const current = panel.querySelector('.bc-log');
        if (signature === panel.signature ||
            (current && current.scrollHeight - current.scrollTop - current.clientHeight > 20))
            return;
    }
    panel.signature = signature;
    const { rows, rates } = data;
    const ui = createBotHistoryUi(panel, url, rows);
    const { q, make, sessions, keys, title, address, list, avatar, clock, shelf, menu, log } = ui;
    const openShelf = createBotShelf(ui, url);
    const openRates = createBotRates(ui, rates, endpoint);
    function renderList() {
        list.replaceChildren();
        const term = q('input').value.trim().toLowerCase();
        for (const k of keys) {
            const msgs = sessions.get(k), r = msgs.at(-1);
            if (![title(k), address(k), ...msgs.map((m) => m.sender)].join(' ').toLowerCase().includes(term))
                continue;
            const item = make('button', list, '', 'bc-item');
            item.setAttribute('aria-pressed', String(k === panel.dataset.current));
            avatar(item, title(k), k.includes(':dm:') && r.user);
            const label = make('span', item);
            make('time', label, clock(r.time));
            make('b', label, title(k));
            make('small', label, r.answer ? '我：' + r.answer : r.sender + '：' + (r.text || r.status));
            item.onclick = () => show(k);
        }
        if (!list.children.length)
            make('small', list, keys.length ? '无匹配会话' : '暂无会话');
        q('aside footer').textContent = '白名单 · ' + keys.length + ' 个会话';
    }
    function show(k) {
        q('.bc-pop')?.remove();
        panel.dataset.current = k || '';
        renderList();
        shelf.hidden = menu.hidden = !k;
        shelf.onclick = () => openShelf(k);
        log.replaceChildren();
        if (!k)
            return make('small', log, '收到白名单消息后，会话会出现在这里');
        q('article b').textContent = title(k);
        q('article small').textContent = (k.includes(':dm:') ? '私聊' : '群聊') + ' · ' + address(k);
        menu.onclick = () => openRates(k);
        function bubble(right, name, text, detail, id) {
            const line = make('div', log, '', 'bc-msg' + (right ? ' bc-out' : ''));
            avatar(line, name, id);
            const col = make('div', line);
            make('small', col, name);
            const d = make('details', col);
            make('summary', d, text);
            make('div', d, detail);
            d.ontoggle = () => {
                if (d.open)
                    d.scrollIntoView({ block: 'nearest' });
            };
        }
        function renderRound(r) {
            make('small', log, new Date(r.time).toLocaleString('zh-CN'));
            if (!r.proactive)
                bubble(false, r.sender, r.text, '小模型预判 · ' + r.prediction, r.user);
            bubble(true, r.proactive ? '主动发言' : '我', r.answer || r.status, [r.status, r.model, r.thinking || '本轮暂无可用思考记录'].filter(Boolean).join('\n'), r.bot);
        }
        const rounds = sessions.get(k);
        let start = rounds.length;
        function prependBatch() {
            const height = log.scrollHeight;
            const top = log.scrollTop;
            const end = start;
            start = Math.max(0, end - 20);
            const existing = Array.from(log.children || []);
            if (start) {
                const more = make('button', log, '加载更早消息（剩余 ' + start + ' 轮）', 'bc-earlier');
                more.type = 'button';
                more.onclick = () => {
                    more.remove();
                    prependBatch();
                };
            }
            rounds.slice(start, end).forEach(renderRound);
            if (existing.length) {
                log.append(...existing);
                log.scrollTop = top + log.scrollHeight - height;
            }
        }
        prependBatch();
        log.scrollTop = log.scrollHeight;
    }
    q('aside button').onclick = () => panel.parentElement.querySelector('[data-refresh]').click();
    q('input').oninput = renderList;
    show(sessions.has(panel.dataset.current) ? panel.dataset.current : keys[0]);
}
function createBotHistoryUi(panel, url, rows) {
    const sessions = new Map();
    for (const r of rows) {
        if (!sessions.has(r.sessionKey))
            sessions.set(r.sessionKey, []);
        sessions.get(r.sessionKey).push(r);
    }
    const keys = [...sessions.keys()].sort((a, b) => sessions.get(b).at(-1).time - sessions.get(a).at(-1).time);
    panel.className = 'bot-chat';
    panel.innerHTML =
        '<aside><header><input type="search" placeholder="搜索会话" aria-label="搜索会话"><button title="刷新会话">↻</button></header><div class="bc-scroll"></div><footer></footer></aside><article><header><b></b><small></small><button aria-label="发言频率">•••</button></header><div class="bc-log bc-scroll"></div><footer>点收到的消息看预判　·　点发出的消息看思考</footer></article>';
    const q = (s) => panel.querySelector(s);
    const list = q('aside div'), log = q('.bc-log'), menu = q('article button');
    const make = (tag, parent, text, cls) => {
        const el = document.createElement(tag);
        if (cls)
            el.className = cls;
        el.textContent = text || '';
        parent.append(el);
        return el;
    };
    const photos = new Map();
    const shelf = make('button', q('article header'), '表情');
    shelf.style.marginLeft = '0';
    menu.before(shelf);
    function avatar(el, name, id) {
        const icon = make('i', el, Array.from(name)[0]);
        if (!id)
            return;
        if (!photos.has(id))
            photos.set(id, api(`${url}/avatar/${id}`).catch(() => null));
        photos.get(id).then((r) => {
            if (!icon.isConnected || !r?.image)
                return;
            const img = new Image(40, 40);
            img.style.borderRadius = 'inherit';
            img.onload = () => icon.replaceChildren(img);
            img.src = r.image;
        });
    }
    const clock = (t) => new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    const address = (k) => k.split(':').slice(4).join(' / ');
    const title = (k) => {
        const r = sessions.get(k).at(-1);
        return k.includes(':dm:') ? r.sender : r.title || '群聊 ' + address(k);
    };
    return { q, make, sessions, keys, title, address, list, avatar, clock, shelf, menu, log };
}
function createBotShelf({ q, make }, url) {
    function openShelf(scope) {
        q('.bc-pop')?.remove();
        const pop = make('div', q('article'), '', 'bc-pop');
        const head = make('div', pop, '', 'bc-row');
        make('b', head, '本会话收藏');
        make('button', head, '关闭').onclick = () => pop.remove();
        const file = make('input', pop);
        file.type = 'file';
        file.accept = 'image/png,image/jpeg,image/webp,image/gif';
        file.style.width = '100%';
        const keyword = make('input', pop);
        keyword.placeholder = '回复包含此词时自动发，留空手动';
        keyword.style.width = '100%';
        const add = make('button', pop, '收藏图片 · 最大 1 MiB');
        const msg = make('small', pop), items = make('div', pop);
        async function run(action, id) {
            if (add.disabled)
                return;
            add.disabled = true;
            try {
                let data;
                if (action === 'add') {
                    const f = file.files?.[0];
                    if (!f || f.size > 1048576)
                        throw Error('请选择 1 MiB 内图片');
                    data = await new Promise((ok, fail) => {
                        const reader = new FileReader();
                        reader.onload = () => ok(reader.result.split(',')[1]);
                        reader.onerror = fail;
                        reader.readAsDataURL(f);
                    });
                }
                const r = await api(`${url}/stickers`, 'POST', { scope, action, id, data, keyword: keyword.value });
                if (!r.ok)
                    throw Error(r.error);
                msg.textContent = action === 'send' ? '已发送' : '共 ' + r.items.length + ' 张';
                items.replaceChildren();
                for (const item of r.items) {
                    const row = make('div', items, '', 'bc-row');
                    const img = make('img', row);
                    img.width = img.height = 42;
                    img.style.objectFit = 'contain';
                    api(`${url}/stickers`, 'POST', { scope, action: 'preview', id: item.id })
                        .then((p) => {
                        if (p.ok && row.isConnected)
                            img.src = p.items;
                    })
                        .catch(error => { if (error?.name !== 'AbortError')
                        globalThis.noteFallback?.('bot-chat:preview:chatImage'); });
                    make('small', row, item.keyword || item.format + ' ' + item.id.slice(0, 5));
                    make('button', row, '发送').onclick = () => run('send', item.id);
                    make('button', row, '移除').onclick = () => run('remove', item.id);
                }
            }
            catch (e) {
                msg.textContent = e.message;
            }
            finally {
                add.disabled = false;
            }
        }
        add.onclick = () => run('add');
        run('list');
    }
    return openShelf;
}
function createBotRates({ q, make, sessions }, rates, endpoint) {
    function openRates(k) {
        if (q('.bc-pop'))
            return q('.bc-pop').remove();
        const pop = make('div', q('article'), '', 'bc-pop');
        const row = () => make('div', pop, '', 'bc-row');
        const head = row();
        make('b', head, '发言频率');
        const close = make('button', head, '×');
        close.style.flex = 'none';
        close.onclick = () => pop.remove();
        const group = k.includes(':group:');
        const tabs = row(), base = make('button', tabs, group ? '本群' : '本会话');
        const member = make('button', tabs, '指定成员');
        member.hidden = !group;
        const select = make('select', pop);
        select.style.width = '100%';
        for (const [id, name] of new Map(sessions.get(k).map((m) => [m.user, m.sender])))
            select.add(new Option(name + ' · ' + id, id));
        function slider(label, max, unit) {
            const line = row();
            make('b', line, label);
            const value = make('output', line);
            const input = make('input', pop);
            input.type = 'range';
            input.max = String(max);
            input.setAttribute('aria-label', label);
            input.oninput = () => (value.textContent = input.value + unit);
            return input;
        }
        const daily = slider('主动发言上限', 24, ' 次 / 天'), passive = slider('被动回复', 100, '%');
        make('p', pop, '主动发言默认关闭。收到消息后安静一小时，9–22 时尝试接话，次数跨日重置。被动概率仅作用于已放行消息，直接提及或回复机器人优先。');
        const hint = make('small', pop), actions = row();
        const reset = make('button', actions), save = make('button', actions, '✓ 保存频率');
        save.dataset.apply = '';
        let scope;
        function load(person) {
            select.hidden = !person;
            base.setAttribute('aria-pressed', String(!person));
            member.setAttribute('aria-pressed', String(person));
            scope = person ? k + '/' + select.value : k;
            const rate = rates[scope] || rates[k] || { daily: 0, passive: 100 };
            daily.value = String(rate.daily);
            passive.value = String(rate.passive);
            daily.oninput();
            passive.oninput();
            reset.textContent = person ? '跟随本群' : '恢复默认';
            hint.textContent = rates[scope] ? '已单独设置' : person ? '跟随本群' : '默认频率';
        }
        base.onclick = () => load(false);
        member.onclick = select.onchange = () => load(true);
        load(false);
        async function submit(rate) {
            const target = scope;
            save.disabled = reset.disabled = true;
            try {
                const r = await api(endpoint, 'POST', { scope: target, rate });
                if (!r?.ok)
                    throw Error(r?.error || '保存失败');
                if (rate)
                    rates[target] = rate;
                else
                    delete rates[target];
                if (scope === target) {
                    load(!select.hidden);
                    hint.textContent = '已保存';
                }
            }
            catch (e) {
                hint.textContent = e.message;
            }
            finally {
                save.disabled = reset.disabled = false;
            }
        }
        reset.onclick = () => submit(null);
        save.onclick = () => submit({ daily: +daily.value, passive: +passive.value });
    }
    return openRates;
}
