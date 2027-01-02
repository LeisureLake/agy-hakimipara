import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { buildAgyCliEnv } from '../src/v5/agy-home-runtime.js';
import { executeAgyCliPrintTurn } from '../src/v5/agy-cli-print.js';
import * as config from '../src/v5/console-config.js';

test('#414 CLI children, sandbox bindings and standalone hosts stay distinct', () => {
  const baseEnv = { PATH: process.env.PATH };
  assert.equal(buildAgyCliEnv({ baseEnv, injectSystemProxy: false }).QQ_CAT_CHILD_CLI, undefined);
  const env = buildAgyCliEnv({ childCli: true, baseEnv, injectSystemProxy: false });
  assert.equal(env.QQ_CAT_CHILD_CLI, '1');
  assert.equal(baseEnv.QQ_CAT_CHILD_CLI, undefined);
  const inherited = buildAgyCliEnv({
    childCli: true,
    platform: 'win32',
    baseEnv: { qq_cat_child_cli: '0' },
    injectSystemProxy: false,
  });
  assert.equal(inherited.qq_cat_child_cli, undefined);
  assert.equal(inherited.QQ_CAT_CHILD_CLI, '1');
  for (const flag of ['1', 'yes', ' True '])
    assert.equal(config.isChildCliConsoleMcp({ QQ_CAT_CHILD_CLI: flag }), true);
  assert.ok(config.isChildCliConsoleMcp({ QQ_BRIDGE_SELF_KEY: 'synthetic' }));
  assert.ok(config.isChildCliConsoleMcp({ QQ_BRIDGE_AGENT_TOKEN: randomUUID() }));
  assert.equal(config.isChildCliConsoleMcp({}), false);
  assert.equal(config.isChildCliConsoleMcp({ QQ_CAT_CHILD_CLI: '0', QQ_BRIDGE_SELF_KEY: '  ' }), false);
});

test('#414 two short console children initialize and exit without contacting or recycling the parent', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'child-console-'));
  const calls = [];
  const parent = createServer((req, res) => {
    calls.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({ ok: true, pid: process.pid, ownerState: { ownerKind: 'standalone', attachedMcpClients: [] } }),
    );
  });
  t.after(async () => {
    parent.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  parent.listen(0, '127.0.0.1');
  await once(parent, 'listening');
  const port = parent.address().port;
  await writeFile(path.join(dir, 'config.json'), JSON.stringify({ consolePort: port, consoleToken: randomUUID() }));
  const baseEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: dir,
    TMP: dir,
    USERPROFILE: dir,
    HOME: dir,
    LOCALAPPDATA: dir,
    APPDATA: dir,
  };
  const env = buildAgyCliEnv({ childCli: true, dataDir: dir, baseEnv, injectSystemProxy: false });
  assert.equal(env.QQ_CAT_DATA_DIR, dir);
  const root = path.resolve('.');
  for (const round of [1, 2]) {
    const child = spawn(process.execPath, [path.join(root, 'src/mcp-console-app.js')], {
      cwd: root,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const ended = once(child, 'exit');
    child.stderr.resume();
    const input = createInterface({ input: child.stdout });
    const timer = new AbortController();
    const timeout = delay(13000, null, { signal: timer.signal }).catch(() => null);
    try {
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'initialize',
          id: round,
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } },
        }) + '\n',
      );
      const response = await Promise.race([once(input, 'line'), ended.then(() => null), timeout]);
      assert.ok(response, 'initialize must not time out or exit early');
      const message = JSON.parse(response[0]);
      assert.equal(message.id, round);
      assert.equal(message.jsonrpc, '2.0');
      assert.ok(
        !message.error &&
          message.result?.protocolVersion &&
          message.result.serverInfo?.name &&
          message.result.capabilities,
      );
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      await delay(round === 1 ? 4500 : 1200);
      assert.equal(child.exitCode, null);
      assert.deepEqual(calls, []);
      child.stdin.end();
      assert.deepEqual(await Promise.race([ended, timeout]), [0, null]);
      assert.deepEqual(calls, []);
    } finally {
      timer.abort();
      if (child.exitCode === null && !child.signalCode) child.kill();
      input.close();
    }
  }
});

test('#414 the print entry used by Qzone marks the actual spawn environment', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cli-print-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const stop = new Error('end synthetic spawn');
  let flag;
  await assert.rejects(
    executeAgyCliPrintTurn({
      binaryPath: path.join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy'),
      dataDir: dir,
      workspaceDir: dir,
      botAgyHome: dir,
      spawnImpl(_file, _args, options) {
        flag = options.env.QQ_CAT_CHILD_CLI;
        throw stop;
      },
    }),
    (err) => err === stop,
  );
  assert.equal(flag, '1');
});
