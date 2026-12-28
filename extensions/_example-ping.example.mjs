export default {
    id: 'example-ping',
    name: '示例 Ping 扩展',
    version: '1.0.0',
    description: '收到 /ping 时直接 0-Token 秒回 pong，支持控制台动态修改回复文案与试跑调试。',
    settings: [
        {
            key: 'prefix',
            label: '回复前缀',
            type: 'text',
            default: 'pong!',
            description: '收到 /ping 时返回的开头文本',
        },
        { key: 'showSession', label: '附带会话标识', type: 'boolean', default: true },
    ],
    commands: {
        '/ping': async ({ sessionKey, config }) => ({
            handled: true,
            reply: `${config?.prefix || 'pong!'} (来自热插拔扩展${config?.showSession !== false ? ` · ${sessionKey}` : ''})`,
        }),
    },
    actions: {
        preview: {
            label: '预览回复效果',
            run: async ({ config }) => ({
                preview: `${config?.prefix || 'pong!'} (来自热插拔扩展)`,
            }),
        },
    },
    hooks: {
    // onMessage: async ({ sessionKey, text, config }) => ({ block: false }),
    // onBeforeWake: async ({ sessionKey, reason, config }) => ({ skip: false }),
    // onAfterReply: async ({ sessionKey, text, config }) => {},
    // onConfigChange: async ({ config }) => {},
    },
};
