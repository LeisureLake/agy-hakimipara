export default {
    id: 'demo-greet',
    name: 'Demo Greet',
    version: '1.0.0',
    commands: [
        {
            trigger: '/greet',
            description: 'greet test',
            handler: async ({ argsText }) => `喵呜你好：${argsText || '群友'}`,
        },
        {
            trigger: '/slowop',
            description: 'timeout test',
            handler: async () => new Promise(() => { }),
        },
    ],
    hooks: {
        onMessageSummary: async ({ count }) => ({ taggedCount: (count || 0) + 1 }),
    },
};
