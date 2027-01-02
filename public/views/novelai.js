(() => {
    const panel = document.getElementById('novelStudio');
    if (!panel) return;
    const el = id => panel.querySelector('#nai' + id);
    const fields = el('Fields');
    const byName = name => name === 'shape' ? fields.querySelector('[name="shape"]:checked') : fields.elements.namedItem(name);
    const status = msg => { el('Status').textContent = msg; };
    const formats = { landscape: [1216, 832, '横'], square: [1024, 1024, '方'], portrait: [832, 1216, '竖'] };
    let saved, dirty = false, pending = false;

    function preview() {
        const [w, h, shape] = formats[byName('shape').value];
        el('Frame').style.aspectRatio = w + ' / ' + h;
        el('Frame').style.setProperty('--nai-width', w / Math.max(w, h));
        el('Size').textContent = '画幅示意 · ' + w + ' × ' + h;
        el('Sample').textContent = '/nai ' + shape + ' a cat by the window, moonlit lake';
        const steps = byName('steps').valueAsNumber;
        el('Params').textContent = (steps || '—') + ' 步 · 每日 ' + (byName('dailyLimit').value || '—') + ' 次';
        const risk = steps > 28;
        const v5 = byName('model').value.startsWith('nai-diffusion-5-');
        el('Cost').classList.toggle('nai-warning', risk);
        const blocked = dirty ? '请先保存设置。' : !saved.settings.enabled ? '开启并保存后可用。'
            : saved.used === null ? '用量记录异常。' : saved.used >= saved.settings.dailyLimit ? '今日已达上限。' : '';
        el('Copy').disabled = !!blocked;
        el('Cost').textContent = blocked + '发送后请求 1 张，可能扣除 Anlas。' + (risk
            ? '超过 28 步，Opus 也可能扣费。'
            : v5 ? '请留意 V5 的 Opus 用量。' : '以服务端计费为准。');
    }

    function apply(result) {
        saved = result;
        for (const [name, value] of Object.entries(result.settings)) {
            if (name === 'shape') {
                for (const radio of fields.querySelectorAll('[name="shape"]')) radio.checked = radio.value === value;
            } else if (name === 'enabled') byName(name).checked = value;
            else byName(name).value = value ?? '';
        }
        el('Token').value = '';
        el('Token').placeholder = saved.hasToken ? '已保存，留空保留原令牌' : '粘贴 Persistent API Token';
        el('Forget').hidden = !saved.hasToken;
        el('Usage').textContent = result.used === null ? '用量记录异常，已暂停' :
            '今日已请求 ' + result.used + ' / ' + saved.settings.dailyLimit + ' 次';
        el('Badge').textContent = result.settings.enabled ? '已开启' : '已关闭';
        dirty = false;
        preview();
    }

    function collect() {
        const settings = {};
        for (const name of Object.keys(saved.settings)) {
            const input = byName(name);
            if (input.type === 'number') {
                if (!input.checkValidity()) {
                    el('Advanced').open = true;
                    input.reportValidity();
                    status('请检查采样与用量参数。');
                    return;
                }
                settings[name] = input.value === '' ? null : input.valueAsNumber;
            } else settings[name] = name === 'enabled' ? input.checked : input.value;
        }
        const token = el('Token').value.trim();
        if (settings.enabled && !saved.hasToken && !token) {
            status('请先填入持久令牌。');
            el('Token').focus();
            return;
        }
        return { settings, token, revision: saved.revision };
    }

    async function sync(body) {
        if (pending) return;
        if (window.__CAT_MCP_APP__ || !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
            status('请在本机浏览器打开控制台，登录后管理点单设置。');
            return;
        }
        pending = true;
        fields.disabled = el('Save').disabled = el('Load').disabled = true;
        status(body ? '正在保存…' : '正在读取…');
        try {
            const data = await api('/api/novelai/config', body ? 'POST' : 'GET', body);
            if (!data?.ok) {
                status(data?.error || '无法读取点单设置。');
                return;
            }
            apply(data);
            status(body ? (body.forget ? '令牌已清除，点单已关闭。' : '点单设置已保存。') : '');
        } catch {
            status('未能确认结果，请重新载入。');
        } finally {
            pending = false;
            el('Load').disabled = false;
            fields.disabled = el('Save').disabled = !saved;
        }
    }

    fields.addEventListener('input', () => {
        dirty = true;
        status('尚未保存');
        preview();
    });
    panel.addEventListener('toggle', () => {
        if (panel.open && !dirty) void sync();
    });
    el('Load').addEventListener('click', () => {
        if (!dirty || confirm('放弃未保存的点单设置，重新载入？')) void sync();
    });
    el('Save').addEventListener('click', () => {
        const body = collect();
        if (body) void sync(body);
    });
    el('Forget').addEventListener('click', () => {
        if (confirm('清除系统凭据库中的 NovelAI 令牌并关闭点单？未保存的修改将丢弃。'))
            void sync({ revision: saved.revision, settings: { ...saved.settings, enabled: false }, forget: true });
    });
    async function copyCommand(id, message) {
        try {
            await navigator.clipboard.writeText(el(id).textContent);
            status(message + (dirty ? '设置尚未保存。' : ''));
        } catch { status('请手动复制所选指令。'); }
    }
    el('CopyHelp').addEventListener('click', () => copyCommand('Help', '已复制 /nai，查看帮助不扣费。'));
    el('Copy').addEventListener('click', () => copyCommand('Sample', '已复制点单示例。发到主人私聊后可能扣费。'));
})();
