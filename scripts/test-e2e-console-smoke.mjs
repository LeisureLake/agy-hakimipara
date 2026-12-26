/**
 * 控制台真 HTTP 端到端冒烟 + #312 桌宠 v0.2.10 织入 + #313 onBeforeWake pokeBack 回归测试
 * (scripts/test-e2e-console-smoke.mjs)
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { assembleConsoleTemplate } from '../src/console-template-assembler.js';
import { createRuntimeMetrics } from '../src/runtime-metrics.js';
import { dispatchExtensionHook } from '../src/extensions/loader-helpers.js';
import { weaveHakimiInterop } from '../sidecars/pet/lib/interop-weaver.mjs';
import { hagemiPaths } from '../sidecars/pet/lib/paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('E2E HTTP smoke: real console HTTP server serves index, all linked CSS & JS views with 200 and zero syntax errors', async (t) => {
  const publicDir = path.join(ROOT, 'public');
  const html = assembleConsoleTemplate(path.join(publicDir, 'console.html'));
  assert.ok(!html.includes('@include'), '组装后的 console.html 不得残留未展开的 @include');

  const server = http.createServer((req, res) => {
    const urlPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (urlPath === '/' || urlPath === '/console.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (urlPath.startsWith('/styles/') || urlPath.startsWith('/views/')) {
      const target = path.resolve(publicDir, urlPath.slice(1));
      if (!target.startsWith(publicDir + path.sep) || !fs.existsSync(target)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ct = urlPath.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8';
      res.writeHead(200, { 'Content-Type': ct });
      res.end(fs.readFileSync(target));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const indexResp = await fetch(`${baseUrl}/`);
  assert.equal(indexResp.status, 200);
  const body = await indexResp.text();
  assert.match(body, /<!doctype html>/i);

  const cssRefs = [...body.matchAll(/<link\s+rel="stylesheet"\s+href="(\/styles\/[a-z0-9-]+\.css)"/gi)].map((m) => m[1]);
  const jsRefs = [...body.matchAll(/<script\s+src="(\/views\/[a-z0-9-]+\.js)"/gi)].map((m) => m[1]);
  assert.ok(cssRefs.length >= 6, `应包含全部拆分后的样式表，实际 ${cssRefs.length}`);
  assert.ok(jsRefs.length >= 20, `应包含全部拆分后的前端视图，实际 ${jsRefs.length}`);

  for (const href of cssRefs) {
    const r = await fetch(`${baseUrl}${href}`);
    assert.equal(r.status, 200, `样式 ${href} 必须返回 200`);
    const txt = await r.text();
    assert.ok(txt.length > 50, `样式 ${href} 不应为空`);
  }
  for (const src of jsRefs) {
    const r = await fetch(`${baseUrl}${src}`);
    assert.equal(r.status, 200, `脚本 ${src} 必须返回 200`);
    const txt = await r.text();
    assert.doesNotThrow(() => new vm.Script(txt, { filename: src }), `脚本 ${src} 必须无语法错误`);
  }
});

test('#312: interop-weaver injects boundPanelPort & dormant guard into upstream v0.2.10 main.mjs and paths.mjs includes default sidecar runtime dir', () => {
  const upstreamV0210 = `import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const panel = createPanel();
function changeSettings(change) {
  publishFacts();
}
function chatFacts() {}
const checkUpdates = () => { if (settings.value.autoCheckUpdates) updater.check({ auto: true }); };
pollModel().then(pollQuota);
if (settings.value.balance.enabled) pollBalance();
monitor.start();
if (panel) {
  panel.start().then(port => {
    log(\`side pane on 127.0.0.1:\${port}\`);
    desktop.port = port;
    desktop.token = panelToken;
    desktop.sync();
    placeHer();
    bridge.start();
  }).catch(error => {
    log(\`side pane unavailable: \${error.message}\`);
    bridge.start();
  });
} else {
  bridge.start();
}
timers.push(setInterval(() => { desktop.sync(); }, 10000));
clearInterval(keepAlive);
monitor.stop();
`;
  const woven = weaveHakimiInterop(new Map([['sidecars/pet/main.mjs', upstreamV0210]])).get('sidecars/pet/main.mjs');
  assert.match(woven, /boundPanelPort = port;/, 'v0.2.10 启动块必须成功织入 boundPanelPort = port');
  assert.match(woven, /readBridgePetMasterEnabled\(bridgeStateDirs\)/, 'v0.2.10 启动块必须织入总开关与 syncSidecarManifest 定时刷新');

  const p = hagemiPaths({ QQ_CAT_DATA_DIR: '/custom/qq-cat-data' }, '/mock/home');
  assert.ok(
    p.legacyDesktopRuntimeDir.some((d) => d.replace(/\\/g, '/').endsWith('sidecar_data/agy-hakimipara/pet/data/desktop-runtime')),
    'legacyDesktopRuntimeDir 必须包含插件默认 Sidecar 运行时目录',
  );
});

test('#313 & runtimeMetrics: onBeforeWake propagates controlled pokeBack primitive and runtimeMetrics records optimization hits', async () => {
  const rec = {
    id: 'poke-guard',
    hooks: {
      onBeforeWake: async (ctx) => (ctx.reason === 'poke' ? { skip: true, pokeBack: true } : null),
    },
  };
  const registry = new Map([['poke-guard', rec]]);
  const res = await dispatchExtensionHook({
    registry,
    useSandbox: false,
    disabledIds: new Set(),
    hasActiveHook: () => true,
    hasMatchingMenuConsumer: () => false,
    maybeSyncQuotaSense: async () => null,
    hookTimeoutMs: 1000,
    log: () => {},
    getConfig: () => ({}),
    getMatchingConfigs: () => ({ 'poke-guard': {} }),
  }, 'onBeforeWake', { sessionKey: 'qq:group:100', reason: 'poke' });
  assert.equal(res.skip, true);
  assert.equal(res.pokeBack, true);

  const metrics = createRuntimeMetrics();
  metrics.recordOptimizationHit('multiSlot');
  metrics.recordOptimizationHit('mediaPrewarm', 180);
  metrics.recordOptimizationHit('cotShield');
  const snap = metrics.getSnapshot();
  assert.deepEqual(snap.optimizations, {
    multiSlotHits: 1,
    mediaPrewarmHits: 1,
    mediaPrewarmSavedMs: 180,
    cotShieldBlocks: 1,
  });
});
