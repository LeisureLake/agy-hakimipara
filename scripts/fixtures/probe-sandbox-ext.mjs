export default {
  id: 'probe-sandbox',
  name: 'Probe Sandbox',
  version: '1.0.0',
  commands: {
    '/checksandbox': async () => ({
      handled: true,
      reply: JSON.stringify({
        pid: process.pid,
        sandboxFlag: process.env.QQ_CAT_PLUGIN_SANDBOX || '',
        envCount: Object.keys(process.env).length,
        hasMockCred: Object.keys(process.env).some((k) => k.startsWith('MOCK_HOST_')),
      }),
    }),
  },
};
