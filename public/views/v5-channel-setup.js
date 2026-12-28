function renderBotAgyHomePanel(agyInfo) {
    if (!agyInfo)
        return;
    const chk = document.getElementById('obBotAgyHomeEnabled');
    const box = document.getElementById('obBotAgyHomeBox');
    const inp = document.getElementById('obBotAgyHomeInput');
    const credEl = document.getElementById('obBotAgyHomeCredStatus');
    const cmdEl = document.getElementById('obBotAgyHomeLoginCmd');
    const enabled = Boolean(agyInfo.botAgyHomeEnabled ?? agyInfo.botAgyHome);
    if (chk)
        chk.checked = enabled;
    if (box)
        box.hidden = !enabled;
    if (inp) {
        if (agyInfo.botAgyHomePath !== undefined) {
            inp.value = agyInfo.botAgyHomePath || '';
        }
        if (agyInfo.botAgyHomeDefault) {
            inp.placeholder = `留空默认使用：${agyInfo.botAgyHomeDefault}`;
        }
    }
    const st = agyInfo.botAgyHomeStatus || {};
    const syncButton = document.getElementById('obSyncBotHomeCredsBtn');
    if (syncButton)
        syncButton.hidden = !!st.interactiveOnly;
    if (cmdEl && st.loginCommand) {
        cmdEl.textContent = st.loginCommand;
    }
    if (credEl) {
        const syncTime = st.lastSyncedAt
            ? ` · 上次同步 ${new Date(st.lastSyncedAt).toLocaleTimeString('zh-CN', { hour12: false })}`
            : '';
        if (st.interactiveOnly && st.hasCredentials) {
            credEl.textContent = '宿主已确认隔离目录的登录状态。';
            credEl.className = 'meta ok';
        }
        else if (st.interactiveOnly) {
            credEl.textContent = '独立版不读取登录凭据。如果尚未登录，请使用终端引导隔离登录。';
            credEl.className = 'meta';
        }
        else if (st.hasCredentials) {
            credEl.textContent = `检测到隔离目录认证文件，登录状态以客户端连接结果为准。${syncTime}`;
            credEl.className = 'meta ok';
        }
        else if (st.desktopHasCredentials) {
            credEl.textContent =
                '💡 隔离目录尚未确认登录。保存设置不会自动同步，请使用终端引导完成登录。';
            credEl.className = 'meta';
        }
        else {
            credEl.textContent =
                '⚠️ 隔离目录与桌面主目录均未检测到 CLI 登录凭据；请点击下方「🔑 终端引导隔离登录」或复制命令完成一次 agy login';
            credEl.className = 'meta err';
        }
        if (st.interactiveOnly && st.hasThirdPartyPluginsOrHooks) {
            credEl.textContent += ' 隔离目录中发现插件或钩子文件，请确认是否需要保留。';
            credEl.className = 'meta';
        }
    }
}
const EXT_OPENAI_PRESETS = {
    qwen: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    glm: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.7-flash' },
    qianfan: { baseUrl: 'https://qianfan.baidubce.com/v2', model: 'ernie-4.5-turbo-128k' },
    deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
    openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    siliconflow: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3' },
    openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat' },
    ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
};
