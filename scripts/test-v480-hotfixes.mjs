import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { weaveMainMjs } from '../sidecars/pet/lib/interop-weaver.mjs';
import { executeControlledPokeBackV2 } from '../src/bridge/wake-scheduler-runtime.js';
import { createSqliteMemoryEngine } from '../src/memory-sqlite.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('=== v4.8.0 遗漏热修回归测试 (#312 / #313 / #296) ===');

await test('1. #312 桌宠 interop-weaver 兼容上游 v0.2.10 多行连续注释并正确注入 boundPanelPort 与 syncSidecarManifest', () => {
  const upstreamV0210Sample = `
import { trustSystemCerts } from './lib/system-ca.mjs';
import { RendererBridge } from './lib/cdp.mjs';
const { geminiDir, appDataDir, dataDir, desktopRuntimeDir } = hagemiPaths();
const settings = new SettingsStore(join(dataDir, 'settings.json'));
const panelPort = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.HAGEMI_PANEL_PORT) || 0;
const panelToken = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '';
const preloadFile = join(appDataDir, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js');
const scripts = { pane: 'a', desktop: 'b' };
const panel = panelPort ? new PanelServer({
  port: panelPort,
  token: panelToken,
  onMessage: onPetMessage,
  script: host => scripts[host] || scripts.pane,
}) : null;
function placeHer() {
  pets.broadcast({ t: 'desktop', desktop: desktop.status() });
}
function chatFacts() { return []; }
pollModel().then(pollQuota);
if (settings.value.balance.enabled) pollBalance();
monitor.start();
if (panel) {
  panel.start().then(port => {
    log(\`side pane on 127.0.0.1:\${port}\`);
    // Upstream v0.2.10 comment line 1
    // Upstream v0.2.10 comment line 2
    desktop.port = port;
    desktop.token = panelToken;
    desktop.sync();
    placeHer();
    bridge.start();
  }).catch(error => {
    // Error comment line 1
    // Error comment line 2
    log(\`side pane unavailable: \${error.message}\`);
    bridge.start();
  });
} else {
  bridge.start();
}
// Timer comment line 1
// Timer comment line 2
timers.push(setInterval(() => { desktop.sync(); }, 10000));
`;
  const woven = weaveMainMjs(upstreamV0210Sample);
  assert.match(woven, /boundPanelPort = port;/, '必须成功注入 boundPanelPort = port');
  assert.match(woven, /syncSidecarManifest\(\)/, '必须成功注入 syncSidecarManifest()');
});

await test('2. #313 零 Token 回戳仅移除当前 poke 条目，保留此前普通消息未读队列', async () => {
  const poked = [];
  const st = {
    lastUnreadSeq: 12,
    unread: [
      { seq: 10, sender: '路人甲', userId: '10001', isSelf: false, isPoke: false, text: '在吗，帮我看看这个问题' },
      { seq: 11, sender: '路人乙', userId: '10002', isSelf: false, isPoke: true, text: '[拍了拍你]' },
      { seq: 12, sender: '路人丙', userId: '10003', isSelf: false, isPoke: false, text: '我也问一句' },
    ],
    recentMessages: [],
  };
  let saved = false;
  const ok = await executeControlledPokeBackV2({
    key: 'qq:group:998877',
    st,
    v2ToolEnabled: (name) => name === 'sendPoke',
    getBotForKey: () => ({
      async send(action, params) {
        poked.push({ action, params });
      },
    }),
    saveSocialV2State: () => { saved = true; },
    log: () => {},
  });
  assert.equal(ok, true);
  assert.equal(saved, true);
  assert.equal(poked.length, 1);
  assert.equal(poked[0].action, 'group_poke');
  assert.equal(poked[0].params.user_id, 10002);
  // 关键断言：仅移除 seq=11 的 poke，seq=10 和 seq=12 的普通消息必须保留！
  assert.deepEqual(st.unread.map((m) => m.seq), [10, 12], '普通消息未读队列不得被回戳顺带清空');
});

await test('3. #296 L0 原始流裁剪按 scope 独立水位线保护，不被死水群全局最小水位线拖死', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-296-wm-'));
  try {
    const mem = createSqliteMemoryEngine({ stateDir: tmpDir, log: () => {} });
    const now = Date.now();
    // 1) 死水群只有 1 条很旧的事件，水位线停在 id=1
    mem.recordEvent({
      scope: 'qq:group:90001',
      userId: '1001',
      nickname: '旧群友',
      text: '一条很早以前的死水群消息',
      ts: now - 10 * 86_400_000,
    });
    mem.setWatermark('qq:group:90001', 1);

    // 2) 活跃群灌入 260 条事件，水位线推进到最新
    for (let i = 1; i <= 260; i += 1) {
      mem.recordEvent({
        scope: 'qq:group:90002',
        userId: '2002',
        nickname: '水群群友',
        text: `活跃群日常消息编号 ${i}`,
        ts: now - (260 - i) * 1000,
      });
    }
    mem.setWatermark('qq:group:90002', 261);

    const res = mem.runSleepConsolidation({ nowMs: now, maxRawEvents: 200 });
    assert.ok(res.trimmedEvents >= 50, `活跃群应被正常裁剪至少 50 条，实际 trimmedEvents=${res.trimmedEvents}`);
    mem.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

console.log(`=== 完成：${passed} 项通过 ===`);
