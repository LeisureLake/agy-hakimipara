import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { buildAgyCliEnv } from '../src/v5/agy-home-runtime.js';
import { isChildCliConsoleMcp } from '../src/v5/console-config.js';
import { ensureBridgeRunning } from '../src/mcp-console-app.js';
import { isPidAlive, probeBridgeVersionInfo, recycleRunningBridge } from '../src/bridge-lifecycle.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function cleanRmSync(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  } catch {}
}

function tryGetFreeLoopbackPort() {
  return new Promise((resolve) => {
    const srv = http.createServer();
    srv.once('error', () => resolve(0));
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address()?.port || 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForBridgeReady(port, consoleToken, timeoutMs = 9000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ver = await probeBridgeVersionInfo({ port, consoleToken, timeoutMs: 800 });
    if (ver?.ok && ver.bootId && !ver.restarting) return ver;
    await new Promise((r) => setTimeout(r, 140));
  }
  return null;
}

async function killTrackedPid(pid) {
  if (!pid || !isPidAlive(pid)) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {}
  for (let i = 0; i < 20; i += 1) {
    if (!isPidAlive(pid)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {}
}

test('ChildCliMcp-1: buildAgyCliEnv marks child CLI processes and isChildCliConsoleMcp detects child/sandbox envs', async () => {
  const built = buildAgyCliEnv({ baseEnv: { PATH: process.env.PATH || '' }, injectSystemProxy: false });
  assert.equal(built.QQ_CAT_CHILD_CLI, '1');
  assert.equal(isChildCliConsoleMcp(built), true);
  assert.equal(isChildCliConsoleMcp({ QQ_CAT_CHILD_CLI: 'true' }), true);
  assert.equal(isChildCliConsoleMcp({ QQ_BRIDGE_SELF_KEY: 'qq:group:10001' }), true);
  assert.equal(isChildCliConsoleMcp({ QQ_BRIDGE_AGENT_TOKEN: 'agt_dummy_token' }), true);
  assert.equal(isChildCliConsoleMcp({}), false);
  assert.equal(isChildCliConsoleMcp({ QQ_CAT_CHILD_CLI: '0' }), false);

  const port = await ensureBridgeRunning({ reloadOnOwnerChange: true, env: { QQ_CAT_CHILD_CLI: '1' } });
  assert.ok(Number.isInteger(port) && port > 0);
});

test('ChildCliMcp-2: E2E — consecutive child agy CLI mcp-console-app spawns never claim or recycle parent standalone bridge', async (t) => {
  const bridgePort = await tryGetFreeLoopbackPort();
  if (!bridgePort) {
    t.skip('Current sandbox forbids binding loopback port');
    return;
  }

  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-child-cli-e2e-'));
  const consoleToken = 'child-cli-e2e-token-1234567890abcd';
  const spawned = new Set();

  try {
    fs.writeFileSync(
      path.join(tmpDataDir, 'config.json'),
      JSON.stringify(
        {
          consolePort: bridgePort,
          consoleToken,
          ownerQQ: '',
          allow: { groups: [], private: [], allowAllWhenEmpty: false },
          agy: { backendMode: 'client-ls', contextGuard: { enabled: false } },
          onebot: { preset: 'napcat-reverse', mode: 'ws-reverse', reversePath: '/onebot/v11/ws' },
        },
        null,
        2,
      ),
      'utf8',
    );

    const bridge = spawn(process.execPath, [path.join(REPO_ROOT, 'src', 'bridge.js')], {
      cwd: REPO_ROOT,
      env: { ...process.env, QQ_CAT_DATA_DIR: tmpDataDir },
      stdio: 'ignore',
    });
    spawned.add(bridge.pid);

    const initialVer = await waitForBridgeReady(bridgePort, consoleToken, 9000);
    assert.ok(initialVer?.ok, 'bridge.js must become ready');
    assert.equal(initialVer.ownerState?.ownerKind, 'standalone');
    assert.deepEqual(initialVer.ownerState?.attachedMcpClients, []);

    // Simulate two consecutive child `agy --print` turns (e.g. Qzone text compose -> native image-generator)
    // each booting mcp-console-app.js with the environment built by buildAgyCliEnv().
    const { QQ_CAT_DATA_DIR: _ignoredDataDir, ...cleanBaseEnv } = process.env;
    const childEnv = buildAgyCliEnv({
      dataDir: tmpDataDir,
      baseEnv: cleanBaseEnv,
      injectSystemProxy: false,
    });
    assert.equal(childEnv.QQ_CAT_DATA_DIR, path.resolve(tmpDataDir));

    for (let round = 1; round <= 2; round += 1) {
      const childMcp = spawn(process.execPath, [path.join(REPO_ROOT, 'src', 'mcp-console-app.js')], {
        cwd: REPO_ROOT,
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      spawned.add(childMcp.pid);

      let earlyExit = null;
      let stdoutBuf = '';
      let stderrBuf = '';
      let resolvedInit = null;
      const initReady = new Promise((resolve) => {
        resolvedInit = resolve;
      });
      childMcp.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('{')) continue;
          try {
            const msg = JSON.parse(line);
            if (msg && msg.jsonrpc === '2.0' && msg.id === 1) {
              resolvedInit(Boolean(msg.result && typeof msg.result === 'object' && !msg.error));
            }
          } catch {}
        }
      });
      childMcp.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
      });
      const exitPromise = new Promise((resolve) => {
        childMcp.once('exit', (code, signal) => {
          earlyExit = { code, signal };
          resolvedInit(false);
          resolve({ code, signal });
        });
      });

      const initReq = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'child-cli-test', version: '1.0.0' },
        },
      });
      childMcp.stdin.write(`${initReq}\n`);

      const handshakeOk = await Promise.race([
        initReady,
        new Promise((resolve) => setTimeout(() => resolve(false), 4000)),
      ]);
      assert.equal(handshakeOk, true, `round ${round}: child mcp-console-app must complete MCP initialize handshake (stderr: ${stderrBuf})`);

      // Wait past mcp-console-app's 800ms boot reconcile timer and verify process stayed alive
      await new Promise((r) => setTimeout(r, 1300));
      assert.equal(earlyExit, null, `round ${round}: child mcp-console-app exited prematurely (${JSON.stringify(earlyExit)}, stderr: ${stderrBuf})`);

      childMcp.stdin.end();
      const exited = await Promise.race([
        exitPromise,
        new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      assert.deepEqual(
        exited,
        { code: 0, signal: null },
        `round ${round}: child mcp-console-app must exit cleanly with code 0 after stdin close (got ${JSON.stringify(exited)}, stderr: ${stderrBuf})`,
      );
      spawned.delete(childMcp.pid);
    }

    const afterVer = await probeBridgeVersionInfo({ port: bridgePort, consoleToken, timeoutMs: 1500 });
    assert.ok(afterVer?.ok, 'Parent standalone bridge must remain alive');
    assert.equal(afterVer.bootId, initialVer.bootId, 'Parent bridge must NOT be recycled/restarted by child CLI MCP');
    assert.equal(afterVer.pid, initialVer.pid, 'Parent bridge PID must remain unchanged');
    assert.equal(afterVer.ownerState?.ownerKind, 'standalone', 'Child CLI MCP must NOT overwrite standalone ownerKind');
    assert.deepEqual(
      afterVer.ownerState?.attachedMcpClients,
      [],
      'Child CLI MCP must NOT register transient PIDs into attachedMcpClients',
    );

    await recycleRunningBridge({ port: bridgePort, dataDir: tmpDataDir, consoleToken });
  } finally {
    for (const pid of spawned) {
      await killTrackedPid(pid);
    }
    cleanRmSync(tmpDataDir);
  }
});
