const ownerControlFlags = {
    recent: '最近消息和成员', history: '检索历史', memory: '群长期记忆',
    replies: '按需查回复', send: '确认后代发', share: '逐条批准指定记忆'
};
const ownerControlModes = {
    off: '完全隔离', read: '单向读取', control: '主人总控', both: '指定双向互通'
};
function ownerControlElement(tag, text = '') {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
}
function ownerControlButton(label, click) {
    const el = ownerControlElement('button', label);
    el.type = 'button';
    el.addEventListener('click', click);
    return el;
}
function ownerControlField(label, type, value) {
    const el = ownerControlElement('label', label + ' ');
    const input = ownerControlElement('input');
    input.type = type;
    if (type === 'checkbox')
        input.checked = value === 'true';
    else
        input.value = value;
    if (type !== 'checkbox')
        input.style.maxWidth = '100%';
    el.style.display = 'inline-flex';
    el.style.alignItems = 'center';
    el.style.flexWrap = 'wrap';
    el.style.gap = '0.45rem';
    el.append(input);
    return { el, input };
}
function ownerControlDate(value) {
    if (!value)
        return '';
    const date = new Date(value);
    return new Date(value - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function ownerControlPreset(group, mode) {
    const read = mode !== 'off';
    return { id: group.id, name: group.name, mode, recent: read, history: read, memory: read, replies: read,
        send: mode === 'control' || mode === 'both', share: mode === 'both' };
}
function ownerControlCard(group, source, clear) {
    const grant = source ?? ownerControlPreset(group, 'off');
    const panel = ownerControlElement('details');
    panel.className = 'settings-group';
    const header = ownerControlElement('summary');
    header.style.overflowWrap = 'anywhere';
    const select = ownerControlElement('select');
    select.dataset.aqSkip = '1';
    select.setAttribute('aria-label', '按群预设 ' + group.name);
    for (const [mode, name] of Object.entries(ownerControlModes))
        select.add(new Option(name, mode));
    select.value = grant.mode;
    const paused = ownerControlField('暂停', 'checkbox', String(grant.paused === true));
    const caps = ownerControlElement('div');
    caps.className = 'row';
    caps.style.flexWrap = 'wrap';
    const boxes = new Map();
    for (const key of Object.keys(ownerControlFlags)) {
        const field = ownerControlField(ownerControlFlags[key], 'checkbox', String(grant[key] === true));
        boxes.set(key, field.input);
        caps.append(field.el);
    }
    const limit = ownerControlField('每次条数（1–20）', 'number', String(grant.limit ?? 10));
    const hours = ownerControlField('查询小时数（1–720）', 'number', String(grant.hours ?? 24));
    const expiry = ownerControlField('有效期至（留空表示长期授权）', 'datetime-local', ownerControlDate(grant.expiresAt));
    Object.assign(limit.input, { min: '1', max: '20', required: true });
    Object.assign(hours.input, { min: '1', max: '720', required: true });
    const preview = ownerControlElement('p');
    const render = (reset) => {
        const choice = select.value;
        const preset = ownerControlPreset(group, choice);
        const allowed = [];
        for (const [key, box] of boxes) {
            if (reset)
                box.checked = preset[key];
            box.disabled = !preset[key];
            if (box.checked && !box.disabled)
                allowed.push(ownerControlFlags[key]);
        }
        const stopped = paused.input.checked || (expiry.input.value && Date.parse(expiry.input.value) <= Date.now());
        header.textContent = group.name + '（' + group.id + '） · ' + ownerControlModes[choice] + (stopped ? ' · 已暂停或到期' : '');
        preview.textContent = '主人可用 ' + (stopped ? '无' : allowed.join('、') || '无') + '。本群可见 ' +
            (stopped ? '无' : allowed.filter(s => s === ownerControlFlags.send || s === ownerControlFlags.share).join('、') || '无') + '。';
    };
    panel.addEventListener('change', e => render(e.target === select));
    const remove = ownerControlButton('撤销本群授权', () => { select.value = 'off'; render(true); });
    const controls = ownerControlElement('div');
    controls.style.cssText = 'display:grid;gap:12px;padding:12px;grid-template-columns:repeat(auto-fit,minmax(min(215px,100%),1fr))';
    caps.style.gridColumn = preview.style.gridColumn = '1 / -1';
    controls.append(select, paused.el, caps, limit.el, hours.el, expiry.el, preview, remove, ownerControlButton('清除本群指定记忆', clear));
    panel.append(header, controls);
    render(false);
    function read() {
        const g = ownerControlPreset(group, select.value);
        for (const [key, box] of boxes)
            g[key] = box.checked && !box.disabled;
        return { ...g, paused: paused.input.checked, limit: limit.input.valueAsNumber, hours: hours.input.valueAsNumber,
            expiresAt: expiry.input.value ? Date.parse(expiry.input.value) : 0 };
    }
    return { panel, read };
}
function renderOwnerControl(host, data, update) {
    const p = data.policy;
    const form = ownerControlElement('form');
    form.style.cssText = 'display:grid;gap:12px;min-width:0;grid-template-columns:minmax(0,1fr)';
    const enabled = ownerControlField('启用主人私聊总控', 'checkbox', String(p.enabled));
    const heading = ownerControlElement('p', 'QQ 机器人 ' + (p.botId || '未连接') + ' · 主人 ' + (p.ownerId || '未配置') +
        ' · 已批准指定记忆 ' + data.memoryCount + ' 条');
    const hint = ownerControlElement('p', '只有主人从 QQ 私聊明确查询时才读取，不订阅、不推送。默认最近 10 条，最多 20 条，群材料合计最多 1,200 字节。未选择的群保持隔离。');
    const help = ownerControlElement('p', '试试“查项目群最近十条”“回复项目群第 1 条，说八点到”“记住，项目群周五开会，只在这个群生效”。代发与共享记忆需要分别确认。引用回执可按需查回复。');
    const groups = new Map(data.available.map(g => [g.id, g]));
    for (const grant of p.groups)
        if (!groups.has(grant.id))
            groups.set(grant.id, grant);
    const cards = [];
    const privacy = ownerControlElement('p', '试试“今天项目群发生了什么”“搜索项目群关于测试版本的消息”“查项目群长期记忆”。长期记忆只查授权时段内能核实机器人、角色和群来源的本地记录。启用指定共享后，本群相关提问可将已批准的资料送入本轮模型请求。撤销不会删除已经送达的消息。');
    form.append(heading, enabled.el, hint, help, privacy);
    for (const group of groups.values()) {
        const card = ownerControlCard(group, p.groups.find(g => g.id === group.id), () => {
            if (confirm('清除该群指定记忆？未保存的设置将丢失。'))
                void update({ clearGroup: group.id, version: p.version });
        });
        cards.push(card);
        form.append(card.panel);
    }
    if (!cards.length)
        form.append(ownerControlElement('p', '未找到可授权的 QQ 群，请先检查机器人连接和群白名单。'));
    const save = ownerControlElement('button', '保存逐群授权');
    save.type = 'submit';
    const stop = ownerControlButton('紧急关闭并撤销全部授权', () => { void update({ policy: { ...p, enabled: false, groups: [] } }); });
    stop.className = 'danger';
    save.className = 'primary';
    const actions = ownerControlElement('div');
    actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';
    actions.append(save, ownerControlButton('刷新', () => { void update(); }), stop);
    form.append(ownerControlElement('p', '撤销或修改须保存生效。紧急关闭立即生效。'), actions);
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!confirm('保存将使原有授权和回执失效，请确认已逐群检查可见范围。'))
            return;
        const selected = enabled.input.checked ? cards.map(c => c.read()).filter(g => g.mode !== 'off') : [];
        void update({ policy: { ...p, enabled: enabled.input.checked, groups: selected } });
    });
    host.replaceChildren(form);
}
async function initOwnerControl() {
    const host = document.getElementById('ownerControlHost');
    if (!host)
        return;
    const status = ownerControlElement('p');
    status.setAttribute('role', 'status');
    host.replaceChildren(status);
    let generation = 0;
    async function update(body) {
        if (!host || !host.contains(status))
            return;
        const current = ++generation;
        status.textContent = body ? '正在提交授权变更…' : '正在读取授权…';
        try {
            const result = await api('/api/owner-control', body ? 'POST' : 'GET', body);
            if (!host.contains(status) || generation !== current)
                return;
            if (!result.policy || result.ok === false || !Array.isArray(result.available))
                throw Error('invalid response');
            renderOwnerControl(host, result, update);
            status.textContent = body ? '已更新授权' : '';
            host.prepend(status);
        }
        catch {
            if (generation === current)
                status.textContent = '操作未确认。请检查控制台认证和连接，刷新后核对实际状态。';
        }
    }
    await update();
}
