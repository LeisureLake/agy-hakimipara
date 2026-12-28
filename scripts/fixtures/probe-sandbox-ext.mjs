export default {
    id: 'probe-sandbox',
    name: 'Probe Sandbox',
    version: '1.0.0',
    commands: {
        '/checksandbox': async () => {
            const keys = Object.keys(process.env);
            return {
                handled: true,
                reply: JSON.stringify({
                    pid: process.pid,
                    sandboxFlag: process.env.QQ_CAT_PLUGIN_SANDBOX || '',
                    envCount: keys.length,
                    hasMockCred: keys.some((k) => k.startsWith('MOCK_HOST_')),
                }),
            };
        },
    },
};
