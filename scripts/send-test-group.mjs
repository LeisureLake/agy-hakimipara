// 向指定名称的 QQ 群发送一条测试消息（通过运行中的桥接代理或直连 OneBot 网关）。
// 用法：node scripts/send-test-group.mjs <群名关键词> [消息内容]
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import fs from 'node:fs';
import path from 'node:path';
import { ensureRuntimeInitialized } from '../src/runtime-paths.js';
import { OneBotClient, normalizeOneBotConfig, text } from '../src/onebot-client.js';
const dataDir = ensureRuntimeInitialized().dataDir;
const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
const keyword = process.argv[2] ?? '测试';
const message = process.argv[3] ?? '【桥接测试】我是 Antigravity QQ 猫猫，已通过 OneBot v11 接入本群～';
const bridgePort = Number(cfg.consolePort) || 3120;
async function callViaBridge(action, params = {}) {
    if (!cfg.consoleToken)
        return null;
    try {
        const res = await fetch(`http://127.0.0.1:${bridgePort}/api/onebot/proxy`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-console-token': cfg.consoleToken,
            },
            body: JSON.stringify({ action, params }),
            signal: AbortSignal.timeout(6000),
        });
        if (!res.ok)
            return null;
        const j = await res.json();
        return j?.ok ? j.data : null;
    }
    catch {
        return null;
    }
}
let list = await callViaBridge('get_group_list', {});
let bot = null;
try {
    if (!Array.isArray(list)) {
        const ob = normalizeOneBotConfig(cfg.onebot || {});
        bot = new OneBotClient({ ...ob, reconnect: false });
        await bot.connect();
        const groups = await bot.call('get_group_list', {});
        list = Array.isArray(groups) ? groups : (groups?.data ?? []);
    }
    console.log(`共 ${list.length} 个群：`, list
        .map((g) => `${g.group_id}(${g.group_name})`)
        .join('、'));
    const target = list.find((g) => String(g.group_name ?? '').includes(keyword));
    if (!target) {
        console.error(`❌ 未找到名称包含「${keyword}」的群`);
        process.exit(1);
    }
    if (bot) {
        const result = await bot.sendGroupMessage(target.group_id, text(message));
        console.log(`✅ 已发送到群 ${target.group_id}（${target.group_name}）: ${message}`);
        console.log('  响应:', JSON.stringify(result));
    }
    else {
        const res = await fetch(`http://127.0.0.1:${bridgePort}/api/send/group`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-console-token': cfg.consoleToken,
            },
            body: JSON.stringify({ groupId: String(target.group_id), text: message }),
        });
        const out = await res.json();
        if (!res.ok || out?.ok === false)
            throw new Error(out?.error || `HTTP ${res.status}`);
        console.log(`✅ 已通过桥接发送到群 ${target.group_id}（${target.group_name}）: ${message}`);
    }
}
catch (error) {
    console.error('❌ 发送失败:', error instanceof Error ? error.message : String(error));
    process.exit(1);
}
finally {
    try {
        bot?.close();
    }
    catch {
        traceFallback('scripts.send-test-group:cleanup:close');
    }
}
