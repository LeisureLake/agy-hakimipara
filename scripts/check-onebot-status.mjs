// 查询当前配置的 OneBot v11 网关与 QQ 账号连接状态。
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import fs from 'node:fs';
import path from 'node:path';
import { ensureRuntimeInitialized } from '../src/runtime-paths.js';
import { normalizeOneBotConfig, probeOneBotConnection } from '../src/onebot-client.js';
const dataDir = ensureRuntimeInitialized().dataDir;
const cfgPath = path.join(dataDir, 'config.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const bridgePort = Number(cfg.consolePort) || 3120;
const ob = normalizeOneBotConfig(cfg.onebot || {});
console.log('当前数据目录:', dataDir);
console.log('OneBot 配置:');
console.log(`  preset    = ${ob.preset}`);
console.log(`  mode      = ${ob.mode}`);
console.log(`  wsReverse = ws://127.0.0.1:${bridgePort}${ob.reversePath}`);
console.log(`  wsUrl     = ${ob.wsUrl || '(未配置)'}`);
console.log(`  httpUrl   = ${ob.httpUrl || '(未配置)'}`);
console.log(`  token     = ${ob.accessToken ? '已配置' : '未配置'}`);
// 先尝试通过运行中的桥接查询（兼容反向 WebSocket 模式）
if (cfg.consoleToken) {
    try {
        const res = await fetch(`http://127.0.0.1:${bridgePort}/api/status`, {
            headers: { 'x-console-token': cfg.consoleToken },
            signal: AbortSignal.timeout(3000),
        });
        if (res.ok) {
            const st = await res.json();
            console.log('\n✅ 桥接进程运行中:');
            console.log(`   连接状态: ${st.onebotConnected ? '已连接' : '未连接'} (${st.onebot?.mode || ob.mode})`);
            if (st.onebot?.selfInfo?.nickname || st.onebot?.selfInfo?.user_id) {
                console.log(`   登录账号: ${st.onebot.selfInfo.nickname || ''} (${st.onebot.selfInfo.user_id || ''})`);
            }
            if (st.onebotConnected)
                process.exit(0);
        }
    }
    catch {
        // 桥接未运行，继续直连探测
        traceFallback('scripts.check-onebot-status:fallback:fetch');
    }
}
const probe = await probeOneBotConnection(ob);
console.log('\n探测结果:', JSON.stringify(probe, null, 2));
if (!probe.ok && ob.mode !== 'ws-reverse')
    process.exit(1);
