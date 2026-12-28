export const ONEBOT_MODES = ['ws-reverse', 'ws', 'hybrid'];
/** 主流 OneBot v11 框架接入预设清单（供控制台向导与后端校验共用） */
export const ONEBOT_PRESETS = [
    {
        id: 'napcat-reverse',
        framework: 'NapCatQQ',
        badge: '最省心推荐',
        title: 'NapCatQQ · 反向 WebSocket',
        mode: 'ws-reverse',
        wsUrl: 'ws://127.0.0.1:3001',
        httpUrl: '',
        reversePath: '/onebot/v11/ws',
        summary: '无需在 NapCat 开放端口，只需在 NapCat 网络配置中添加一条「Websocket客户端」指向本桥接地址即可自动连上。',
        steps: [
            '打开 NapCat WebUI（默认 6099 端口）→ 进入「网络配置」→ 点击「新建」→ 选择「Websocket客户端（反向WS）」。',
            'URL 填写下方显示的本机反向 WS 地址（默认 ws://127.0.0.1:3120/onebot/v11/ws）。',
            'Token 填写与下方一致的 Access Token（本机使用也可留空），勾选启用并保存，1~3 秒内即自动显示「已连接」。',
        ],
    },
    {
        id: 'napcat-forward',
        framework: 'NapCatQQ',
        badge: '双通道',
        title: 'NapCatQQ · 正向 WS + HTTP',
        mode: 'hybrid',
        wsUrl: 'ws://127.0.0.1:3001',
        httpUrl: 'http://127.0.0.1:3000',
        reversePath: '/onebot/v11/ws',
        summary: '桥接主动连接 NapCat 的 WebSocket 服务端（3001）与 HTTP 服务端（3000），支持一键读取 onebot11_<QQ>.json。',
        steps: [
            '打开 NapCat WebUI →「网络配置」，启用「Websocket服务器」（端口 3001）与可选「HTTP服务器」（端口 3000）。',
            '点击下方「📂 一键导入本机已有机器人配置」自动读取 config/onebot11_<QQ>.json 中的端口与 Token（或手动粘贴）。',
            '点击下方「保存并立即重连」，立即验证并连入。',
        ],
    },
    {
        id: 'llonebot-reverse',
        framework: 'LLOneBot',
        badge: '零端口配置',
        title: 'LLOneBot / LuckyLilliaBot · 反向 WS',
        mode: 'ws-reverse',
        wsUrl: 'ws://127.0.0.1:3001',
        httpUrl: '',
        reversePath: '/onebot/v11/ws',
        summary: '在 QQ 设置 → LLOneBot 面板里填入反向 WebSocket 地址即可连接。',
        steps: [
            '打开 QQ 设置 →「LLOneBot / LuckyLilliaBot」，启用 OneBot 11 协议与反向 WebSocket。',
            '在「反向 WebSocket 服务地址」中添加 ws://127.0.0.1:3120/onebot/v11/ws。',
            '核对 Token 一致（也可点下方一键导入 LiteLoaderQQNT 配置自动同步 Token）后点击保存。',
        ],
    },
    {
        id: 'llonebot-forward',
        framework: 'LLOneBot',
        badge: '正向连接',
        title: 'LLOneBot · 正向 WS + HTTP',
        mode: 'hybrid',
        wsUrl: 'ws://127.0.0.1:3001',
        httpUrl: 'http://127.0.0.1:3000',
        reversePath: '/onebot/v11/ws',
        summary: '连接 LLOneBot / LuckyLilliaBot 的正向 WebSocket（默认 3001）与 HTTP 服务（默认 3000），支持自动扫描 LiteLoaderQQNT 配置。',
        steps: [
            '在 LLOneBot 设置页开启「正向 WebSocket 服务」（端口 3001）和可选「HTTP 服务」（端口 3000）。',
            '点击下方「📂 一键导入本机已有机器人配置」自动从 Documents/LiteLoaderQQNT/data 读取端口与 Token，点击「保存并立即重连」。',
        ],
    },
    {
        id: 'lagrange-reverse',
        framework: 'Lagrange.OneBot',
        badge: '跨平台轻量',
        title: 'Lagrange.OneBot · 反向 WS',
        mode: 'ws-reverse',
        wsUrl: 'ws://127.0.0.1:8081',
        httpUrl: '',
        reversePath: '/onebot/v11/ws',
        summary: '在 Lagrange 的 appsettings.json 中配置 ReverseWebSocket 指向本桥接。',
        steps: [
            '编辑 Lagrange.OneBot 的 appsettings.json，在 Implementations 中添加 Type 为 "ReverseWebSocket" 的项。',
            'Host 设为 "127.0.0.1"，Port 设为 3120，Suffix 设为 "/onebot/v11/ws"，AccessToken 与下方保持一致。',
            '启动 Lagrange.OneBot 扫码登录后即自动建立连接。',
        ],
    },
    {
        id: 'lagrange-forward',
        framework: 'Lagrange.OneBot',
        badge: '单端口正向',
        title: 'Lagrange.OneBot · 正向 WS',
        mode: 'ws',
        wsUrl: 'ws://127.0.0.1:8081',
        httpUrl: '',
        reversePath: '/onebot/v11/ws',
        summary: '连接 Lagrange 的 ForwardWebSocket（默认 8081，若同时启用了 Http 也会自动识别双通道），支持一键导入 appsettings.json。',
        steps: [
            '在 Lagrange.OneBot 的 appsettings.json 中配置 Type: "ForwardWebSocket"，Port: 8081。',
            '点击下方「📂 一键导入本机已有机器人配置」选择 Lagrange 目录或 appsettings.json，点击「保存并立即重连」。',
        ],
    },
    {
        id: 'openqq-reverse',
        framework: 'OpenQQ',
        badge: '原生轻量',
        title: 'OpenQQ · 反向 WebSocket',
        mode: 'ws-reverse',
        wsUrl: 'ws://127.0.0.1:3001',
        httpUrl: '',
        reversePath: '/onebot/v11/ws',
        summary: '接入 feijx3/OpenQQ（C++ 原生启动器 OneBot v11 桥接），在 OpenQQ WebUI (17860) 或 openqq.json 添加反向 WS 即可连入。',
        steps: [
            '在 OpenQQ 目录运行 npm run webui（默认 http://127.0.0.1:17860）或编辑 config/openqq.json。',
            '在「反向 WebSocket (reverseWs)」新增一项：url 填 ws://127.0.0.1:3120/onebot/v11/ws（注意 URL 不要带 ? 参数，令牌单独填在 token 字段）。',
            '运行 OpenQQ 的 npm start 登录 QQ，出现「QQ 会话就绪」后 1~3 秒自动连入本面板。',
        ],
    },
    {
        id: 'openqq-forward',
        framework: 'OpenQQ',
        badge: '直连 3001',
        title: 'OpenQQ · 正向 WebSocket',
        mode: 'ws',
        wsUrl: 'ws://127.0.0.1:3001',
        httpUrl: 'http://127.0.0.1:5700',
        reversePath: '/onebot/v11/ws',
        summary: '主动连接 OpenQQ 默认开启的正向 WebSocket（3001 端口，可选 HTTP 5700）；支持一键从 config/openqq.json 读取令牌。',
        steps: [
            '确认 OpenQQ 已启动且正向 WebSocket 已启用（默认 127.0.0.1:3001；若额外开启了 HTTP 服务可切为「正向 WS + HTTP」使用 5700 端口）。',
            '点击下方「📂 从本机配置文件导入」选择 OpenQQ 目录或 config/openqq.json 自动填入 16+ 位 accessToken（也可手动粘贴）。',
            '点击「测试连接状态」验证通过后，点击「保存并立即重连」。',
        ],
    },
    {
        id: 'snowluma-forward',
        framework: 'SnowLuma',
        badge: '兼容原配置',
        title: 'SnowLuma · 正向 WS + HTTP',
        mode: 'hybrid',
        wsUrl: 'ws://127.0.0.1:3001',
        httpUrl: 'http://127.0.0.1:3000',
        reversePath: '/onebot/v11/ws',
        summary: '通过标准 OneBot v11 协议连接本机已运行的 SnowLuma（WS 3001 + HTTP 3000），支持一键导入 config/onebot_*.json 令牌。',
        steps: [
            '先自行启动本机已安装的 SnowLuma 并登录 QQ，确认正向 WebSocket（3001）与 HTTP API（3000）处于开启状态。',
            '点击下方「📂 从本机配置文件导入」填入 SnowLuma 目录（或自动扫描），自动提取 config/onebot_<QQ号>.json 中的令牌。',
            '点击「测试连接状态」确认在线后，点击「保存并立即重连」。',
        ],
    },
    {
        id: 'wechat-4x-local',
        hiddenInOnebotOnboarding: true,
        framework: '微信 3.9',
        badge: '仅支持 3.9 · 免Python',
        title: '微信 3.9 · 原生无障碍桥',
        mode: 'ws-reverse',
        wsUrl: 'ws://127.0.0.1:3001',
        httpUrl: '',
        reversePath: '/onebot/v11/ws',
        summary: '旧版 Windows PC 微信 3.9.x 原生无障碍兼容预设（已收拢至「微信通道」底部兼容折叠区）。',
        steps: [
            '请前往接入向导「微信通道」分页，优先使用上方「微信 4.x / Docker 外部桥接」或展开底部「旧版 PC 微信 3.9 本地无障碍桥」。',
        ],
    },
    {
        id: 'custom',
        framework: '通用 OneBot v11',
        badge: '自定义',
        title: '其他标准 OneBot v11 实现',
        mode: 'ws',
        wsUrl: 'ws://127.0.0.1:3001',
        httpUrl: 'http://127.0.0.1:3000',
        reversePath: '/onebot/v11/ws',
        summary: '兼容 OpenShamrock、go-cqhttp 或任意遵循 OneBot v11 标准的正向/反向 WebSocket 与 HTTP 网关。',
        steps: [
            '根据你的机器人框架选择「反向 WebSocket」「正向 WebSocket」或「正向 WS + HTTP」模式。',
            '填写对应的端点地址与 Access Token，使用「测试连接」确认协议握手正常后保存。',
        ],
    },
];
export function normalizeOneBotConfig(raw = {}, legacy = {}) {
    const merged = { ...(legacy || {}), ...(raw || {}) };
    let mode = String(merged.mode || '')
        .trim()
        .toLowerCase();
    if (!ONEBOT_MODES.includes(mode)) {
        if (merged.httpUrl && merged.wsUrl)
            mode = 'hybrid';
        else if (merged.wsUrl)
            mode = 'ws';
        else
            mode = 'ws-reverse';
    }
    const reversePathRaw = String(merged.reversePath || '/onebot/v11/ws').trim();
    const reversePath = (reversePathRaw.startsWith('/') ? reversePathRaw : `/${reversePathRaw}`).replace(/\/+$/, '') ||
        '/onebot/v11/ws';
    return {
        preset: String(merged.preset || 'napcat-reverse').trim() || 'custom',
        mode,
        wsUrl: String(merged.wsUrl ?? 'ws://127.0.0.1:3001').trim(),
        httpUrl: String(merged.httpUrl ?? '')
            .trim()
            .replace(/\/+$/, ''),
        reversePath,
        accessToken: String(merged.accessToken ?? '').trim(),
        httpAccessToken: String(merged.httpAccessToken ?? '').trim(),
        tokenInQuery: merged.tokenInQuery === true,
        silenceWarnMs: Math.max(60_000, Number(merged.silenceWarnMs) || 10 * 60_000),
    };
}
